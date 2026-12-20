import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository, type EntityManager } from 'typeorm';
import { ActivityPushFanoutService } from 'src/push/activity-push-fanout.service';
import { CompanyActivityEvent } from './entities/company-activity-event.entity';
import { activityActorFromUser } from './activity-events.actor.util';
import type AuthUser from 'src/types/auth-user.type';

export interface RecordCompanyActivityParams {
  companyId: number;
  kind: string;
  entityType: string;
  entityId: string | number;
  subjectLabel: string;
  title: string;
  actor?: AuthUser | null;
  occurredAt?: Date;
  metadata?: Record<string, unknown>;
  dedupeKey?: string;
}

@Injectable()
export class ActivityEventsService {
  private readonly logger = new Logger(ActivityEventsService.name);

  constructor(
    @InjectRepository(CompanyActivityEvent)
    private readonly repo: Repository<CompanyActivityEvent>,
    @Optional() private readonly pushFanout?: ActivityPushFanoutService,
  ) {}

  async record(params: RecordCompanyActivityParams): Promise<boolean> {
    const actor = activityActorFromUser(params.actor);
    const row = this.repo.create({
      companyId: params.companyId,
      kind: params.kind,
      entityType: params.entityType,
      entityId: String(params.entityId),
      subjectLabel: params.subjectLabel.trim() || '—',
      title: params.title.trim(),
      actorUserId: actor.actorUserId,
      actorLabel: actor.actorLabel,
      occurredAt: params.occurredAt ?? new Date(),
      metadata: params.metadata ?? null,
      dedupeKey: params.dedupeKey?.trim() || null,
    });

    let inserted = false;
    if (row.dedupeKey) {
      const result = await this.repo
        .createQueryBuilder()
        .insert()
        .into(CompanyActivityEvent)
        .values({
          companyId: row.companyId,
          kind: row.kind,
          entityType: row.entityType,
          entityId: row.entityId,
          subjectLabel: row.subjectLabel,
          title: row.title,
          actorUserId: row.actorUserId,
          actorLabel: row.actorLabel,
          occurredAt: row.occurredAt,
          metadata: row.metadata ?? null,
          dedupeKey: row.dedupeKey,
        } as never)
        .orIgnore()
        .returning('id')
        .execute();
      // Postgres ON CONFLICT DO NOTHING RETURNING: solo hay filas si insertó de verdad.
      // No usar identifiers/generatedMaps: TypeORM a veces los rellena aunque hubo conflicto.
      const raw = result.raw as unknown;
      inserted = Array.isArray(raw) && raw.length > 0;
    } else {
      await this.repo.save(row);
      inserted = true;
    }

    // Solo si el evento realmente se insertó (dedupe evita Push duplicado).
    // Nunca await: el fallo de Push no afecta el record ni la API.
    if (inserted) {
      try {
        this.pushFanout?.scheduleForRecordedActivity(params);
      } catch (err: unknown) {
        this.logger.warn(
          `No se pudo programar Push: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    return inserted;
  }

  /**
   * Borra los eventos ligados a una maniobra eliminada (por entidad o por
   * metadata.tripId) para que no quede rastro en el feed de notificaciones.
   */
  async purgeForTrip(
    companyId: number,
    tripId: number,
    manager?: EntityManager,
  ): Promise<void> {
    const repo = manager
      ? manager.getRepository(CompanyActivityEvent)
      : this.repo;
    await repo
      .createQueryBuilder()
      .delete()
      .from(CompanyActivityEvent)
      .where('company_id = :companyId', { companyId })
      .andWhere(
        `(
          (entity_type = 'trip' AND entity_id = :tripIdText)
          OR metadata ->> 'tripId' = :tripIdText
        )`,
        { tripIdText: String(tripId) },
      )
      .execute();
  }

  /**
   * Una sola consulta antes del cron de hitos: evita N inserts no-op con dedupe.
   */
  async findExistingDedupeKeys(keys: string[]): Promise<Set<string>> {
    const trimmed = [
      ...new Set(keys.map((k) => k.trim()).filter(Boolean)),
    ];
    if (trimmed.length === 0) {
      return new Set();
    }
    const CHUNK = 400;
    const found = new Set<string>();
    for (let i = 0; i < trimmed.length; i += CHUNK) {
      const slice = trimmed.slice(i, i + CHUNK);
      const rows = await this.repo.find({
        where: { dedupeKey: In(slice) },
        select: ['dedupeKey'],
      });
      for (const row of rows) {
        const key = row.dedupeKey?.trim();
        if (key) {
          found.add(key);
        }
      }
    }
    return found;
  }

  async listForCompany(
    companyId: number,
    from: Date,
    to: Date,
    limit: number,
    entityTypes?: string[] | null,
  ): Promise<CompanyActivityEvent[]> {
    if (entityTypes && entityTypes.length === 0) {
      return [];
    }
    const qb = this.repo
      .createQueryBuilder('event')
      .where('event.companyId = :companyId', { companyId })
      .andWhere('event.occurredAt >= :from', { from })
      .andWhere('event.occurredAt <= :to', { to });
    if (entityTypes?.length) {
      qb.andWhere('event.entityType IN (:...entityTypes)', { entityTypes });
    }
    return qb
      .orderBy('event.occurredAt', 'DESC')
      .addOrderBy('event.id', 'DESC')
      .take(limit)
      .getMany();
  }

  /**
   * Resumen ligero para badge: conteo de eventos posteriores a `since`.
   * Usa el índice (company_id, occurred_at). Sin computed dues.
   * `entityTypes` null = sin filtro (admin); [] = nada visible.
   */
  async summarySince(
    companyId: number,
    since: Date,
    entityTypes?: string[] | null,
  ): Promise<{
    hasNew: boolean;
    count: number;
    latestOccurredAt: string | null;
  }> {
    if (entityTypes && entityTypes.length === 0) {
      return { hasNew: false, count: 0, latestOccurredAt: null };
    }
    const qb = this.repo
      .createQueryBuilder('event')
      .select('COUNT(*)', 'cnt')
      .addSelect('MAX(event.occurredAt)', 'latest')
      .where('event.companyId = :companyId', { companyId })
      .andWhere('event.occurredAt > :since', { since });
    if (entityTypes?.length) {
      qb.andWhere('event.entityType IN (:...entityTypes)', { entityTypes });
    }
    const raw = await qb.getRawOne<{
      cnt: string;
      latest: Date | string | null;
    }>();

    const count = Number(raw?.cnt ?? 0);
    const latest = raw?.latest ? new Date(raw.latest) : null;
    return {
      hasNew: count > 0,
      count: Number.isFinite(count) ? count : 0,
      latestOccurredAt:
        latest && !Number.isNaN(latest.getTime()) ? latest.toISOString() : null,
    };
  }
}
