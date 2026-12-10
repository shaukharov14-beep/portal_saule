import postgres from 'postgres';

export type Sql = postgres.Sql;
export type Tx = postgres.TransactionSql;

const globalForDb = globalThis as unknown as { __sql?: Sql };

export function db(): Sql {
  if (!globalForDb.__sql) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set');
    globalForDb.__sql = postgres(url, {
      // Без prepared statements: совместимо с пулерами соединений (pgbouncer, пулер Supabase).
      prepare: false,
      max: Number(process.env.DATABASE_POOL_MAX ?? 5),
      idle_timeout: 20,
      // numeric приходит строкой: деньги не теряют точность при чтении.
    });
  }
  return globalForDb.__sql;
}
