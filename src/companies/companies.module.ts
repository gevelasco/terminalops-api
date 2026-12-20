import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ClientsModule } from '../clients/clients.module';
import { OperatorsModule } from '../operators/operators.module';
import { UnitsModule } from '../units/units.module';
import { EquipmentModule } from '../equipment/equipment.module';
import { TripsModule } from '../trips/trips.module';
import { ExpensesModule } from '../expenses/expenses.module';
import { DestinationRatesModule } from '../destination-rates/destination-rates.module';
import { OperationConfigurationsModule } from '../operation-configurations/operation-configurations.module';
import { OperationalCentersModule } from '../operational-centers/operational-centers.module';
import { DashboardModule } from '../dashboard/dashboard.module';
import { FleetModule } from '../fleet/fleet.module';
import { ReportsModule } from '../reports/reports.module';
import { UsersModule } from '../users/users.module';
import { FuelPriceModule } from '../fuel/fuel-price.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { BillingModule } from '../common/billing/billing.module';
import { Client } from 'src/clients/entities/client.entity';
import { Operator } from 'src/operators/entities/operator.entity';
import { Unit } from 'src/units/entities/unit.entity';
import { Equipment } from 'src/equipment/entities/equipment.entity';
import { Company } from 'src/companies/entities/company.entity';
import { OperationalCenter } from 'src/operational-centers/entities/operational-center.entity';
import { CompaniesController } from './companies.controller';
import { CompaniesService } from './companies.service';
import { DataImportUniquenessService } from './data-import-uniqueness.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Company,
      OperationalCenter,
      Client,
      Operator,
      Unit,
      Equipment,
    ]),
    ClientsModule,
    OperatorsModule,
    UnitsModule,
    EquipmentModule,
    TripsModule,
    ExpensesModule,
    DestinationRatesModule,
    OperationConfigurationsModule,
    OperationalCentersModule,
    DashboardModule,
    ReportsModule,
    FleetModule,
    UsersModule,
    FuelPriceModule,
    NotificationsModule,
    BillingModule,
  ],
  controllers: [CompaniesController],
  providers: [CompaniesService, DataImportUniquenessService],
  exports: [CompaniesService],
})
export class CompaniesModule {}
