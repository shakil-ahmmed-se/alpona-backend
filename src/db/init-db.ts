import 'dotenv/config';
import { getPgPool, initSchema, seedDatabase } from './postgres.config';

async function main() {
  console.log('Connecting to PostgreSQL...');
  await initSchema();
  console.log('Schema initialized.');
  if (process.argv.includes('--reset')) {
    await getPgPool().query(`
      DO $$
      DECLARE r record;
      BEGIN
        FOR r IN (SELECT tablename FROM pg_tables WHERE schemaname = 'public') LOOP
          EXECUTE 'TRUNCATE TABLE ' || quote_ident(r.tablename) || ' RESTART IDENTITY CASCADE';
        END LOOP;
      END $$;
    `);
    console.log('All application tables truncated.');
  }
  await seedDatabase();
  console.log('Seed data applied.');
  await getPgPool().end();
}

main().catch((err) => {
  console.error('Database initialization failed:', err);
  process.exit(1);
});
