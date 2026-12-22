import 'dotenv/config';
import { getPgPool, initSchema, seedDatabase } from './postgres.config';

async function main() {
  console.log('Connecting to PostgreSQL...');
  await initSchema();
  console.log('Schema initialized.');
  await seedDatabase();
  console.log('Seed data applied.');
  await getPgPool().end();
}

main().catch((err) => {
  console.error('Database initialization failed:', err);
  process.exit(1);
});
