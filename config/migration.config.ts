import { DataSource } from 'typeorm';
import { config as loadEnv } from 'dotenv';
import * as path from 'path';
import * as fs from 'fs';
import { typeOrmEntityGlobsFromDir } from '../src/database/typeorm-entity-globs';
import { typeOrmMigrationGlobsFromDir } from '../src/database/typeorm-migration-globs';

const envPath = path.resolve(__dirname, '../.env');
if (fs.existsSync(envPath)) {
  loadEnv({ path: envPath });
} else {
  loadEnv();
}

if (typeof process.env.DB_PASSWORD !== 'string' || process.env.DB_PASSWORD.length === 0) {
  throw new Error(
    'Falta DB_PASSWORD. Copia .env.example a .env:  cp .env.example .env',
  );
}

const srcMigrationsDir = path.join(process.cwd(), 'src', 'migrations');
/** Imagen Docker solo trae `dist/`; `NODE_ENV` vacío en shell ⇒ antes 0 migraciones y "none pending". */
const useSourceTree =
  process.env.NODE_ENV !== 'production' && fs.existsSync(srcMigrationsDir);

const entitiesRoot = path.join(process.cwd(), useSourceTree ? 'src' : 'dist/src');

const dataSource = new DataSource({
  type: 'postgres',
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_DATABASE,
  entities: typeOrmEntityGlobsFromDir(entitiesRoot, {
    includeTypeScript: useSourceTree,
  }),
  migrations: typeOrmMigrationGlobsFromDir(entitiesRoot, {
    includeTypeScript: useSourceTree,
  }),
  migrationsTableName: 'migrations_list',
  migrationsTransactionMode: 'each',
});

export default dataSource;
