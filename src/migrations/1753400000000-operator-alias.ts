import { MigrationInterface, QueryRunner } from 'typeorm';

export class OperatorAlias1753400000000 implements MigrationInterface {
  name = 'OperatorAlias1753400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE terminalops.operators
      ADD COLUMN IF NOT EXISTS alias varchar NULL;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE terminalops.operators
      DROP COLUMN IF EXISTS alias;
    `);
  }
}