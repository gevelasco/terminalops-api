import { MigrationInterface, QueryRunner } from 'typeorm';

export class TripClientPayments1753410000000 implements MigrationInterface {
  name = 'TripClientPayments1753410000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS terminalops.trip_client_payments (
        id serial PRIMARY KEY,
        company_id int NOT NULL,
        trip_id int NOT NULL REFERENCES terminalops.trips(id) ON DELETE CASCADE,
        amount numeric(14, 2) NOT NULL CHECK (amount > 0),
        paid_at timestamptz NOT NULL,
        note text NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_trip_client_payments_company_trip
        ON terminalops.trip_client_payments (company_id, trip_id);
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_trip_client_payments_company_paid_at
        ON terminalops.trip_client_payments (company_id, paid_at);
    `);
    await queryRunner.query(`
      INSERT INTO terminalops.trip_client_payments (company_id, trip_id, amount, paid_at, created_at)
      SELECT
        t.company_id,
        t.id,
        t.client_charge,
        t.client_collected_at,
        t.client_collected_at
      FROM terminalops.trips t
      WHERE t.client_collected_at IS NOT NULL
        AND t.deleted_at IS NULL
        AND COALESCE(t.client_charge, 0) > 0
        AND NOT EXISTS (
          SELECT 1 FROM terminalops.trip_client_payments p
          WHERE p.trip_id = t.id AND p.company_id = t.company_id
        );
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE IF EXISTS terminalops.trip_client_payments;
    `);
  }
}