import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { FileService } from 'src/common/file/file.service';
import { serializeClient } from 'src/common/serializers/client.serializer';
import { Client } from 'src/clients/entities/client.entity';
import { ClientBilling } from 'src/clients/entities/client-billing.entity';
import { ClientContact } from 'src/clients/entities/client-contact.entity';
import { ClientDelivery } from 'src/clients/entities/client-delivery.entity';
import { ClientDocument } from 'src/clients/entities/client-document.entity';
import { ClientPaymentTerms } from 'src/clients/entities/client-payment-terms.entity';
import { DestinationRatesService } from 'src/destination-rates/destination-rates.service';
import { clientPatchActivity } from 'src/activity-events/activity-events.client.util';
import { ActivityEventsService } from 'src/activity-events/activity-events.service';
import { COMPANY_ACTIVITY_KIND } from 'src/activity-events/company-activity-event.kinds';
import type AuthUser from 'src/types/auth-user.type';
import {
  ListResourcePageQueryDto,
  normalizeResourceListLimit,
  normalizeResourceListPage,
  toResourceListResult,
  type ResourceListResult,
} from 'src/common/dto/list-resource-page-query.dto';
import {
  CLIENT_DOCUMENT_SLOTS,
  CLIENT_DOCUMENT_STORAGE_FOLDER,
  type ClientDocumentSlot,
} from './client-document.constants';
import { CreateClientDeliveryDto, CreateClientDto } from './dto/create-client.dto';
import { UpdateClientDto } from './dto/update-client.dto';
import type { ClientPickerOptionDto } from './dto/client-picker-option.dto';
import { normalizeSettlementConsId } from 'src/geo/settlement-cons-id.util';

const CLIENT_RELATIONS = [
  'billing',
  'paymentTerms',
  'deliveries',
  'contacts',
  'documents',
] as const;

export type ClientsFindAllOptions = ListResourcePageQueryDto;

export type ClientsListResult = ResourceListResult<
  ReturnType<typeof serializeClient>
>;

function groupRowsByClientId<T extends { clientId: number }>(
  rows: T[],
): Map<number, T[]> {
  const map = new Map<number, T[]>();
  for (const row of rows) {
    const list = map.get(row.clientId) ?? [];
    list.push(row);
    map.set(row.clientId, list);
  }
  return map;
}

@Injectable()
export class ClientsService {
  constructor(
    @InjectRepository(Client)
    private readonly clientsRepo: Repository<Client>,
    @InjectRepository(ClientBilling)
    private readonly billingRepo: Repository<ClientBilling>,
    @InjectRepository(ClientPaymentTerms)
    private readonly paymentRepo: Repository<ClientPaymentTerms>,
    @InjectRepository(ClientContact)
    private readonly contactsRepo: Repository<ClientContact>,
    @InjectRepository(ClientDelivery)
    private readonly deliveryRepo: Repository<ClientDelivery>,
    @InjectRepository(ClientDocument)
    private readonly documentsRepo: Repository<ClientDocument>,
    private readonly destinationRatesService: DestinationRatesService,
    private readonly activityEvents: ActivityEventsService,
    private readonly fileService: FileService,
  ) {}

  async create(companyId: number, dto: CreateClientDto, actor?: AuthUser) {
    const name = dto.name?.trim() ?? '';
    if (!name) {
      throw new BadRequestException('El nombre del cliente es obligatorio.');
    }
    const duplicate = await this.clientsRepo
      .createQueryBuilder('client')
      .where('client.company_id = :companyId', { companyId })
      .andWhere('client.is_active = true')
      .andWhere('LOWER(TRIM(client.name)) = LOWER(TRIM(:name))', { name })
      .getOne();
    if (duplicate) {
      throw new ConflictException('Ya existe un cliente con ese nombre.');
    }
    const client = this.clientsRepo.create({
      companyId,
      name,
      rfc: dto.rfc,
      relationshipStartedOn: dto.relationshipStartedOn,
      notes: dto.notes,
      isActive: true,
    });
    const saved = await this.clientsRepo.save(client);
    await this.saveNested(companyId, saved.id, dto);
    await this.activityEvents.record({
      companyId,
      kind: COMPANY_ACTIVITY_KIND.CLIENT_CREATED,
      entityType: 'client',
      entityId: saved.id,
      subjectLabel: saved.name?.trim() || `Cliente #${saved.id}`,
      title: 'Alta de cliente',
      actor,
    });
    return this.findOne(companyId, saved.id);
  }

  async findAll(
    companyId: number,
    options?: ClientsFindAllOptions,
  ): Promise<ClientsListResult> {
    const limit = normalizeResourceListLimit(options?.limit);
    const page = normalizeResourceListPage(options?.page);

    const total = await this.clientsRepo.count({
      where: { companyId, isActive: true },
    });

    const idQb = this.clientsRepo
      .createQueryBuilder('client')
      .select('client.id')
      .where('client.companyId = :companyId', { companyId })
      .andWhere('client.isActive = :isActive', { isActive: true })
      .orderBy('client.name', 'ASC');

    if (limit > 0) {
      idQb.skip((page - 1) * limit).take(limit);
    }

    const idRows = await idQb.getMany();
    const ids = idRows.map((row) => row.id);
    const rows =
      ids.length === 0
        ? []
        : await this.loadClientsWithCollections(companyId, ids);

    return toResourceListResult(
      rows.map((row) => serializeClient(row)),
      total,
      page,
      limit,
    );
  }

  /** Página de IDs + 4 consultas por colección (evita producto cartesiano en JOIN). */
  private async loadClientsWithCollections(
    companyId: number,
    ids: number[],
  ): Promise<Client[]> {
    const [clients, deliveries, contacts, documents] = await Promise.all([
      this.clientsRepo.find({
        where: { companyId, id: In(ids) },
        relations: ['billing', 'paymentTerms'],
      }),
      this.deliveryRepo.find({
        where: { clientId: In(ids) },
        order: { sortOrder: 'ASC', id: 'ASC' },
      }),
      this.contactsRepo.find({
        where: { clientId: In(ids) },
        order: { sortOrder: 'ASC', id: 'ASC' },
      }),
      this.documentsRepo.find({
        where: { clientId: In(ids) },
        order: { sortOrder: 'ASC', id: 'ASC' },
      }),
    ]);

    const deliveriesByClient = groupRowsByClientId(deliveries);
    const contactsByClient = groupRowsByClientId(contacts);
    const documentsByClient = groupRowsByClientId(documents);

    const byId = new Map(clients.map((c) => [c.id, c]));
    const ordered: Client[] = [];
    for (const id of ids) {
      const client = byId.get(id);
      if (!client) {
        continue;
      }
      client.deliveries = deliveriesByClient.get(id) ?? [];
      client.contacts = contactsByClient.get(id) ?? [];
      client.documents = documentsByClient.get(id) ?? [];
      ordered.push(client);
    }
    return ordered;
  }

  async findPickerOptions(companyId: number): Promise<ClientPickerOptionDto[]> {
    const rows = await this.clientsRepo
      .createQueryBuilder('client')
      .select('client.id', 'id')
      .addSelect('client.name', 'name')
      .where('client.companyId = :companyId', { companyId })
      .andWhere('client.is_active = TRUE')
      .orderBy('client.name', 'ASC')
      .getRawMany<{ id: string; name: string }>();

    return rows.map((row) => ({
      id: Number(row.id),
      name: row.name?.trim() || 'Sin nombre',
    }));
  }

  async findOne(companyId: number, clientId: number) {
    const client = await this.clientsRepo.findOne({
      where: { companyId, id: clientId },
      relations: [...CLIENT_RELATIONS],
    });
    if (!client) {
      throw new NotFoundException(`Client ${clientId} not found`);
    }
    await this.relinkMissingDeliveryRates(companyId, client.deliveries ?? []);
    return serializeClient(client);
  }

  async update(
    companyId: number,
    clientId: number,
    dto: UpdateClientDto,
    actor?: AuthUser,
  ) {
    const existing = await this.findOne(companyId, clientId);
    await this.clientsRepo.update({ id: clientId, companyId }, {
      name: dto.name,
      rfc: dto.rfc,
      relationshipStartedOn: dto.relationshipStartedOn,
      notes: dto.notes,
    });
    if (
      dto.billing ||
      dto.payment ||
      dto.contacts ||
      dto.deliveries !== undefined ||
      dto.documents !== undefined
    ) {
      await this.saveNested(companyId, clientId, dto);
    }
    const name =
      dto.name?.trim() ||
      (typeof existing['name'] === 'string' ? existing['name'] : '') ||
      `Cliente #${clientId}`;
    await this.activityEvents.record({
      companyId,
      kind: COMPANY_ACTIVITY_KIND.CLIENT_UPDATED,
      entityType: 'client',
      entityId: clientId,
      subjectLabel: name,
      title: clientPatchActivity(existing, dto).title,
      actor,
    });
    return this.findOne(companyId, clientId);
  }

  /** Baja lógica irreversible en producto: no hay PATCH a `isActive: true`. */
  async remove(companyId: number, clientId: number, actor?: AuthUser) {
    const row = await this.clientsRepo.findOne({
      where: { companyId, id: clientId },
      select: ['id', 'isActive', 'name'],
    });
    if (!row) {
      throw new NotFoundException(`Client ${clientId} not found`);
    }
    if (row.isActive === false) {
      return { id: clientId, deleted: true };
    }
    await this.clientsRepo.update(
      { id: clientId, companyId },
      { isActive: false },
    );
    await this.activityEvents.record({
      companyId,
      kind: COMPANY_ACTIVITY_KIND.CLIENT_UPDATED,
      entityType: 'client',
      entityId: clientId,
      subjectLabel: row.name?.trim() || `Cliente #${clientId}`,
      title: 'Cliente dado de baja (inactivo en comercial)',
      actor,
    });
    return { id: clientId, deleted: true };
  }

  private async saveNested(
    companyId: number,
    clientId: number,
    dto: Pick<
      CreateClientDto,
      'billing' | 'payment' | 'contacts' | 'deliveries' | 'documents'
    >,
  ) {
    if (dto.billing) {
      await this.billingRepo.save(
        this.billingRepo.create({ clientId, ...dto.billing }),
      );
    }
    if (dto.payment) {
      await this.paymentRepo.save(
        this.paymentRepo.create({
          clientId,
          hasCredit: dto.payment.hasCredit ?? false,
          creditDays: dto.payment.creditDays,
          approximateCreditAmount: dto.payment.approximateCreditAmount,
          defaultPaymentMethod: dto.payment.defaultPaymentMethod,
        }),
      );
    }
    if (dto.contacts?.length) {
      await this.contactsRepo.delete({ clientId });
      await this.contactsRepo.save(
        dto.contacts.map((c, index) =>
          this.contactsRepo.create({
            clientId,
            ...c,
            sortOrder: index,
          }),
        ),
      );
    }
    if (dto.deliveries !== undefined) {
      const rows = dto.deliveries;
      await this.deliveryRepo.delete({ clientId });
      if (rows.length > 0) {
        const entities = await Promise.all(
          rows.map((row, index) =>
            this.createDeliveryEntity(companyId, clientId, row, index),
          ),
        );
        await this.deliveryRepo.save(entities);
      }
    }
    if (dto.documents !== undefined) {
      // Prefer POST/DELETE /clients/:id/documents for binary files.
      // Nested documents[] remains for legacy metadata sync and preserves storage_key.
      const previous = await this.documentsRepo.find({ where: { clientId } });
      const previousById = new Map(previous.map((d) => [d.id, d]));
      const keptIds = new Set<number>();

      const nextRows = await Promise.all(
        dto.documents.map(async (doc, index) => {
          const existingDocId = await this.resolveDocumentId(clientId, doc.id);
          const previousRow = existingDocId
            ? previousById.get(existingDocId)
            : undefined;
          if (existingDocId) {
            keptIds.add(existingDocId);
          }
          return this.documentsRepo.create({
            ...(existingDocId ? { id: existingDocId } : {}),
            clientId,
            fileName: doc.fileName,
            slot: doc.slot,
            addedAt: doc.addedAt ?? new Date().toISOString().slice(0, 10),
            sortOrder: index,
            storageKey: previousRow?.storageKey ?? null,
            contentType: previousRow?.contentType ?? null,
            sizeBytes: previousRow?.sizeBytes ?? null,
          });
        }),
      );

      for (const row of previous) {
        if (keptIds.has(row.id)) {
          continue;
        }
        if (row.storageKey) {
          await this.fileService.remove(row.storageKey);
        }
      }

      await this.documentsRepo.delete({ clientId });
      if (nextRows.length > 0) {
        await this.documentsRepo.save(nextRows);
      }
    }
  }

  async uploadDocument(
    companyId: number,
    clientId: number,
    slot: ClientDocumentSlot,
    file: Express.Multer.File,
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('file is required');
    }
    if (!(CLIENT_DOCUMENT_SLOTS as readonly string[]).includes(slot)) {
      throw new BadRequestException('Invalid slot');
    }
    await this.assertClientExists(companyId, clientId);

    const uploaded = await this.fileService.upload(
      CLIENT_DOCUMENT_STORAGE_FOLDER,
      file,
    );
    const maxSort = await this.documentsRepo
      .createQueryBuilder('d')
      .select('MAX(d.sort_order)', 'max')
      .where('d.client_id = :clientId', { clientId })
      .getRawOne<{ max: string | null }>();
    const sortOrder = Number(maxSort?.max ?? -1) + 1;

    const saved = await this.documentsRepo.save(
      this.documentsRepo.create({
        clientId,
        slot,
        fileName: uploaded.originalName,
        storageKey: uploaded.url,
        contentType: file.mimetype || null,
        sizeBytes: String(file.size),
        addedAt: new Date().toISOString().slice(0, 10),
        sortOrder: Number.isFinite(sortOrder) ? sortOrder : 0,
      }),
    );

    return {
      id: saved.id,
      clientId: saved.clientId,
      slot: saved.slot,
      fileName: saved.fileName,
      addedAt: saved.addedAt,
      sortOrder: saved.sortOrder,
      hasStoredFile: true,
    };
  }

  async downloadDocument(
    companyId: number,
    clientId: number,
    documentId: number,
  ) {
    const document = await this.findDocumentForClient(
      companyId,
      clientId,
      documentId,
    );
    if (!document.storageKey) {
      throw new NotFoundException(
        `Document ${documentId} has no stored file`,
      );
    }
    return this.fileService.presignedUrl(document.storageKey);
  }

  async removeDocument(
    companyId: number,
    clientId: number,
    documentId: number,
  ) {
    const document = await this.findDocumentForClient(
      companyId,
      clientId,
      documentId,
    );
    if (document.storageKey) {
      await this.fileService.remove(document.storageKey);
    }
    await this.documentsRepo.delete({ id: documentId, clientId });
    return { id: documentId, deleted: true };
  }

  private async assertClientExists(
    companyId: number,
    clientId: number,
  ): Promise<void> {
    const row = await this.clientsRepo.findOne({
      where: { companyId, id: clientId },
      select: ['id'],
    });
    if (!row) {
      throw new NotFoundException(`Client ${clientId} not found`);
    }
  }

  private async findDocumentForClient(
    companyId: number,
    clientId: number,
    documentId: number,
  ): Promise<ClientDocument> {
    await this.assertClientExists(companyId, clientId);
    const document = await this.documentsRepo.findOne({
      where: { id: documentId, clientId },
    });
    if (!document) {
      throw new NotFoundException(`Document ${documentId} not found`);
    }
    return document;
  }

  /** Revincula tarifas cuando el destino existe pero destinationRateId quedó vacío (p. ej. scope estado/municipio). */
  private async relinkMissingDeliveryRates(
    companyId: number,
    deliveries: ClientDelivery[],
  ): Promise<void> {
    for (const delivery of deliveries) {
      if (delivery.destinationRateId != null) {
        continue;
      }
      const matched =
        await this.destinationRatesService.findRateForClientDelivery(companyId, {
          postalCode: delivery.postalCode,
          locality: delivery.locality,
          cityMunicipality: delivery.cityMunicipality,
        });
      if (!matched) {
        continue;
      }
      delivery.destinationRateId = matched.id;
      await this.deliveryRepo.update(
        { id: delivery.id },
        { destinationRateId: matched.id },
      );
    }
  }

  private async createDeliveryEntity(
    companyId: number,
    clientId: number,
    row: CreateClientDeliveryDto,
    sortOrder: number,
  ): Promise<ClientDelivery> {
    const postalCode = row.postalCode?.trim() || undefined;
    const locality = row.locality?.trim() || undefined;
    const cityMunicipality = row.cityMunicipality?.trim() || undefined;
    const matchedRate = await this.destinationRatesService.findRateForClientDelivery(
      companyId,
      {
        postalCode,
        locality,
        cityMunicipality,
      },
    );

    return this.deliveryRepo.create({
      clientId,
      sortOrder,
      postalCode,
      cityMunicipality,
      locality,
      settlementConsId: normalizeSettlementConsId(
        row.settlementConsId,
        postalCode,
      ),
      latitude:
        row.latitude != null && Number.isFinite(row.latitude)
          ? String(row.latitude)
          : undefined,
      longitude:
        row.longitude != null && Number.isFinite(row.longitude)
          ? String(row.longitude)
          : undefined,
      destinationRateId: matchedRate?.id,
    });
  }

  private async resolveDocumentId(
    clientId: number,
    ref?: string | number,
  ): Promise<number | undefined> {
    if (ref == null || ref === '') {
      return undefined;
    }
    const id = typeof ref === 'number' ? ref : Number(ref);
    if (!Number.isInteger(id) || id < 1) {
      return undefined;
    }
    const row = await this.documentsRepo.findOne({
      where: { clientId, id },
      select: ['id'],
    });
    return row?.id;
  }
}
