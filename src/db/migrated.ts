import journal from '../../drizzle/meta/_journal.json';

/**
 * Has this database had every migration this build knows?
 *
 * Migrations run when the app is OPENED. Code that runs without a screen can
 * find itself newer than the tables, the first time after an update.
 */
export function schemaIsCurrent(
  sqlite: { getFirstSync: <T>(sql: string) => T | null },
  known: number = journal.entries.length
): boolean {
  try {
    const row = sqlite.getFirstSync<{ n: number }>('SELECT count(*) AS n FROM __drizzle_migrations');
    return (row?.n ?? 0) >= known;
  } catch {
    // No such table: a database nothing has ever opened.
    return false;
  }
}
