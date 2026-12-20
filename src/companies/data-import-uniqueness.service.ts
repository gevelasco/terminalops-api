import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Client } from 'src/clients/entities/client.entity';
import { Operator } from 'src/operators/entities/operator.entity';
import { Unit } from 'src/units/entities/unit.entity';
import { Equipment } from 'src/equipment/entities/equipment.entity';

export type DataImportUniquenessSnapshotDto = {
  clientNames: string[];
  clientRfcs: string[];
  operatorNames: string[];
  operatorCurps: string[];
  operatorRfcs: string[];
  operatorLicenses: string[];
  unitPlates: string[];
  unitSerials: string[];
  unitMotors: string[];
  equipmentPlates: string[];
  equipmentSerials: string[];
};

function normNameKey(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

function normIdKey(value: string | null | undefined): string {
  return (value ?? '').trim().toUpperCase();
}

/** Claves normalizadas para validar unicidad en importación (sin catálogos completos). */
@Injectable()
export class DataImportUniquenessService {
  constructor(
    @InjectRepository(Client)
    private readonly clientsRepo: Repository<Client>,
    @InjectRepository(Operator)
    private readonly operatorsRepo: Repository<Operator>,
    @InjectRepository(Unit)
    private readonly unitsRepo: Repository<Unit>,
    @InjectRepository(Equipment)
    private readonly equipmentRepo: Repository<Equipment>,
  ) {}

  async buildSnapshot(companyId: number): Promise<DataImportUniquenessSnapshotDto> {
    const [clients, operators, units, equipment] = await Promise.all([
      this.clientsRepo
        .createQueryBuilder('c')
        .select(['c.name', 'c.rfc'])
        .where('c.companyId = :companyId', { companyId })
        .andWhere('c.is_active = TRUE')
        .getMany(),
      this.operatorsRepo
        .createQueryBuilder('o')
        .select(['o.name', 'o.curp', 'o.rfc', 'o.licenseNumber'])
        .where('o.companyId = :companyId', { companyId })
        .andWhere('o.is_active = TRUE')
        .getMany(),
      this.unitsRepo
        .createQueryBuilder('u')
        .select(['u.plate', 'u.serialNumber', 'u.motorNumber'])
        .where('u.companyId = :companyId', { companyId })
        .andWhere('u.is_active = TRUE')
        .getMany(),
      this.equipmentRepo
        .createQueryBuilder('e')
        .select(['e.plate', 'e.serialNumber'])
        .where('e.companyId = :companyId', { companyId })
        .andWhere('e.is_active = TRUE')
        .getMany(),
    ]);

    const clientNames = new Set<string>();
    const clientRfcs = new Set<string>();
    for (const row of clients) {
      const name = normNameKey(row.name);
      if (name) {
        clientNames.add(name);
      }
      const rfc = normIdKey(row.rfc);
      if (rfc) {
        clientRfcs.add(rfc);
      }
    }

    const operatorNames = new Set<string>();
    const operatorCurps = new Set<string>();
    const operatorRfcs = new Set<string>();
    const operatorLicenses = new Set<string>();
    for (const row of operators) {
      const name = normNameKey(row.name);
      if (name) {
        operatorNames.add(name);
      }
      const curp = normIdKey(row.curp);
      if (curp) {
        operatorCurps.add(curp);
      }
      const rfc = normIdKey(row.rfc);
      if (rfc) {
        operatorRfcs.add(rfc);
      }
      const lic = normIdKey(row.licenseNumber);
      if (lic) {
        operatorLicenses.add(lic);
      }
    }

    const unitPlates = new Set<string>();
    const unitSerials = new Set<string>();
    const unitMotors = new Set<string>();
    for (const row of units) {
      const plate = normIdKey(row.plate);
      if (plate) {
        unitPlates.add(plate);
      }
      const serial = normIdKey(row.serialNumber);
      if (serial) {
        unitSerials.add(serial);
      }
      const motor = normIdKey(row.motorNumber);
      if (motor) {
        unitMotors.add(motor);
      }
    }

    const equipmentPlates = new Set<string>();
    const equipmentSerials = new Set<string>();
    for (const row of equipment) {
      const plate = normIdKey(row.plate);
      if (plate) {
        equipmentPlates.add(plate);
      }
      const serial = normIdKey(row.serialNumber);
      if (serial) {
        equipmentSerials.add(serial);
      }
    }

    return {
      clientNames: [...clientNames],
      clientRfcs: [...clientRfcs],
      operatorNames: [...operatorNames],
      operatorCurps: [...operatorCurps],
      operatorRfcs: [...operatorRfcs],
      operatorLicenses: [...operatorLicenses],
      unitPlates: [...unitPlates],
      unitSerials: [...unitSerials],
      unitMotors: [...unitMotors],
      equipmentPlates: [...equipmentPlates],
      equipmentSerials: [...equipmentSerials],
    };
  }
}