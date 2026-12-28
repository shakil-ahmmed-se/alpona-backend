import { QueryResultRow } from 'pg';
import { DatabaseService, Executor } from './database.service';

/**
 * A column assignment tuple: [columnName, value, cast?]. Use the cast for JSONB
 * columns and pass JSON.stringify(value) as the value.
 */
export type ColEntry = [column: string, value: unknown, cast?: string];

export async function insertReturning<T extends QueryResultRow = any>(
  db: DatabaseService,
  executor: Executor,
  table: string,
  entries: ColEntry[],
): Promise<T> {
  const columns = entries.map(([col]) => col).join(', ');
  const placeholders = entries
    .map(([, , cast], i) => (cast ? `$${i + 1}::${cast}` : `$${i + 1}`))
    .join(', ');
  const res = await db.query<T>(
    `INSERT INTO ${table} (${columns}) VALUES (${placeholders}) RETURNING *`,
    entries.map(([, value]) => value),
    executor,
  );
  return res.rows[0];
}

export async function updateReturning<T extends QueryResultRow = any>(
  db: DatabaseService,
  executor: Executor,
  table: string,
  id: string,
  entries: ColEntry[],
  idColumn = 'id',
): Promise<T | undefined> {
  if (entries.length === 0) return undefined;
  const sets = entries
    .map(([col, , cast], i) =>
      cast ? `${col} = $${i + 1}::${cast}` : `${col} = $${i + 1}`,
    )
    .join(', ');
  const res = await db.query<T>(
    `UPDATE ${table} SET ${sets} WHERE ${idColumn} = $${entries.length + 1} RETURNING *`,
    [...entries.map(([, value]) => value), id],
    executor,
  );
  return res.rows[0];
}
