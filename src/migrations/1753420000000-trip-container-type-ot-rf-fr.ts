import { MigrationInterface, QueryRunner } from 'typeorm';

/** Amplía catálogo: Open Top, reefer y flat rack; alias ST/GP ya normalizados en app/API. */
export class TripContainerTypeOtRfFr1753420000000 implements MigrationInterface {
  name = 'TripContainerTypeOtRfFr1753420000000';

  private readonly allowed = [
    '20dc',
    '20hc',
    '20ot',
    '20rf',
    '20fr',
    '40dc',
    '40hc',
    '40ot',
    '40rf',
    '40fr',
    '45hc',
    'na',
  ] as const;

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
ALTER TABLE terminalops.trips
  DROP CONSTRAINT IF EXISTS trips_container_type_check;
`);

    const inList = this.allowed.map((v) => `'${v}'`).join(', ');
    await queryRunner.query(`
ALTER TABLE terminalops.trips
  ADD CONSTRAINT trips_container_type_check
  CHECK (container_type IN (${inList}));
`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
ALTER TABLE terminalops.trips
  DROP CONSTRAINT IF EXISTS trips_container_type_check;
`);

    await queryRunner.query(`
UPDATE terminalops.trip_containers
SET container_type = 'na'
WHERE container_type IN ('20ot', '20rf', '20fr', '40ot', '40rf', '40fr');
`);

    await queryRunner.query(`
UPDATE terminalops.trips
SET container_type = 'na'
WHERE container_type IN ('20ot', '20rf', '20fr', '40ot', '40rf', '40fr');
`);

    await queryRunner.query(`
ALTER TABLE terminalops.trips
  ADD CONSTRAINT trips_container_type_check
  CHECK (container_type IN ('20dc', '20hc', '40dc', '40hc', '45hc', 'na'));
`);
  }
}