import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { closePgPool, getPgPool } from './postgres.config';

/** Either the pool or a client checked out from a transaction. */
export type Executor = Pool | PoolClient;

/** Default platform settings used until a row is written to platform_settings. */
export const DEFAULT_SETTINGS: Record<string, unknown> = {
  storeName: 'Alpona',
  vatRateBps: 750,
  vatRatePercent: 7.5,
  reservationMinutes: 15,
  reservationTtlMinutes: 15,
  codEnabled: true,
  codFailBlockThreshold: 3,
  maxQtyPerVariantPerOrder: 5,
  mockLatencyMsMin: 250,
  mockLatencyMsMax: 700,
  failureInjectionRate: 0,
};

const SETTINGS_KEY = 'global';

const ALL_TABLES = [
  'social_events',
  'social_messages',
  'social_conversation_notes',
  'social_canned_replies',
  'social_conversations',
  'social_accounts',
  'idempotency_keys',
  'oauth_login_codes',
  'oauth_states',
  'otp_records',
  'newsletter_subscribers',
  'contact_messages',
  'audit_logs',
  'wishlists',
  'return_requests',
  'reviews',
  'refunds',
  'stock_reservations',
  'payment_attempts',
  'order_items',
  'orders',
  'flash_sales',
  'promotional_campaigns',
  'coupons',
  'loyalty_ledger',
  'addresses',
  'customers',
  'users',
  'stock_transfers',
  'stock_movements',
  'inventory',
  'product_variants',
  'products',
  'categories',
  'delivery_zones',
  'outlets',
  'platform_settings',
];

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);

  get pool(): Pool {
    return getPgPool();
  }

  async onModuleInit(): Promise<void> {
    await this.runSql('schema.sql');
    await this.ensureSeed();
  }

  async onModuleDestroy(): Promise<void> {
    await closePgPool();
  }

  private readSql(file: 'schema.sql' | 'seed.sql'): string {
    return readFileSync(join(__dirname, file), 'utf8');
  }

  private async runSql(file: 'schema.sql' | 'seed.sql'): Promise<void> {
    await this.pool.query(this.readSql(file));
  }

  /** Applies the schema and inserts canonical seeds only when the DB is empty. */
  private async ensureSeed(): Promise<void> {
    const res = await this.pool.query<{ count: number }>(
      'SELECT COUNT(*)::int AS count FROM outlets',
    );
    if (res.rows[0].count === 0) {
      await this.runSql('seed.sql');
      this.logger.log('Seeded empty database with canonical data');
    }
  }

  /** Raw parameterized query against the shared pool (or a caller's client). */
  query<T extends QueryResultRow = any>(
    text: string,
    params?: unknown[],
    executor: Executor = this.pool,
  ): Promise<QueryResult<T>> {
    return executor.query<T>(text, params as any[] | undefined);
  }

  async rows<T extends QueryResultRow = any>(
    text: string,
    params?: unknown[],
    executor?: Executor,
  ): Promise<T[]> {
    const res = await this.query<T>(text, params, executor);
    return res.rows;
  }

  async one<T extends QueryResultRow = any>(
    text: string,
    params?: unknown[],
    executor?: Executor,
  ): Promise<T | undefined> {
    const res = await this.query<T>(text, params, executor);
    return res.rows[0];
  }

  /** Runs `fn` inside a BEGIN/COMMIT transaction, rolling back on error. */
  async tx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failures; surface the original error.
      }
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Transaction holding the global inventory advisory lock. Serializes stock
   * reservation, deduction, transfer and expiry operations across workers.
   */
  async withInventoryLock<T>(
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    return this.tx(async (client) => {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('alpona:inventory'))",
      );
      return fn(client);
    });
  }

  async getSettings(
    executor: Executor = this.pool,
  ): Promise<Record<string, unknown>> {
    const row = await this.one<{ value: Record<string, unknown> }>(
      'SELECT value FROM platform_settings WHERE key = $1',
      [SETTINGS_KEY],
      executor,
    );
    const stored =
      row?.value && typeof row.value === 'object' && !Array.isArray(row.value)
        ? row.value
        : {};
    return { ...DEFAULT_SETTINGS, ...stored };
  }

  async saveSettings(
    settings: Record<string, unknown>,
    executor: Executor = this.pool,
  ): Promise<void> {
    await this.query(
      `INSERT INTO platform_settings (key, value, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [SETTINGS_KEY, JSON.stringify(settings)],
      executor,
    );
  }

  /**
   * Wipes every application table and re-applies the canonical seed. Used by
   * the e2e suite against a dedicated test database.
   */
  async resetForTests(): Promise<void> {
    await this.runSql('schema.sql');
    await this.pool.query(
      `TRUNCATE TABLE ${ALL_TABLES.join(', ')} RESTART IDENTITY CASCADE`,
    );
    await this.runSql('seed.sql');
  }
}
