import { readFileSync } from 'fs';
import { join } from 'path';
import { Pool, PoolConfig } from 'pg';

export function getPostgresConfig(): PoolConfig {
  if (process.env.DATABASE_URL) {
    return {
      connectionString: process.env.DATABASE_URL,
      ssl:
        process.env.PGSSL === 'true'
          ? { rejectUnauthorized: false }
          : undefined,
    };
  }

  return {
    host: process.env.PGHOST || 'localhost',
    port: Number(process.env.PGPORT || 5432),
    user: process.env.PGUSER || 'postgres',
    password: process.env.PGPASSWORD || 'postgres',
    database: process.env.PGDATABASE || 'alpona_db',
  };
}

let pool: Pool | null = null;

export function getPgPool(): Pool {
  if (!pool) {
    pool = new Pool(getPostgresConfig());
  }
  return pool;
}

export async function initSchema(): Promise<void> {
  const schemaPath = join(__dirname, 'schema.sql');
  const sql = readFileSync(schemaPath, 'utf8');
  await getPgPool().query(sql);
}

export async function seedDatabase(): Promise<void> {
  const seedPath = join(__dirname, 'seed.sql');
  const sql = readFileSync(seedPath, 'utf8');
  await getPgPool().query(sql);
}
