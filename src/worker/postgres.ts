import { Client, types } from "pg";

// D1 returns COUNT/SUM values as numbers; node-postgres defaults int8 to strings.
types.setTypeParser(20, (value) => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new RangeError("Database integer is outside the safe range.");
  return parsed;
});

function toPostgresPlaceholders(sql: string): string {
  let result = "";
  let parameter = 0;
  let quote: "single" | "double" | null = null;

  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index];
    const next = sql[index + 1];

    if (quote) {
      result += character;
      if (quote === "single" && character === "'" && next === "'") {
        result += next;
        index += 1;
      } else if (quote === "double" && character === '"' && next === '"') {
        result += next;
        index += 1;
      } else if ((quote === "single" && character === "'") || (quote === "double" && character === '"')) {
        quote = null;
      }
      continue;
    }

    if (character === "'") quote = "single";
    else if (character === '"') quote = "double";
    if (character === "?") {
      parameter += 1;
      result += `$${parameter}`;
    } else {
      result += character;
    }
  }

  return result;
}

function d1Result<T>(rows: T[], changes: number): D1Result<T> {
  return {
    success: true,
    results: rows,
    meta: {
      duration: 0,
      size_after: 0,
      rows_read: rows.length,
      rows_written: changes,
      last_row_id: 0,
      changed_db: changes > 0,
      changes,
    },
  };
}

export class PostgresStatement implements D1PreparedStatement {
  private values: unknown[] = [];

  constructor(private readonly client: Client, private readonly sql: string) {}

  bind(...values: unknown[]): D1PreparedStatement {
    this.values = values;
    return this;
  }

  private async execute<T>(): Promise<D1Result<T>> {
    const query = rewriteClaimQuery(this.sql);
    if (isDeviceCapacityInsert(query)) return this.executeDeviceInsert<T>(query);
    const response = await this.client.query(toPostgresPlaceholders(query), this.values);
    return d1Result(response.rows as T[], response.rowCount ?? 0);
  }

  private async executeDeviceInsert<T>(query: string): Promise<D1Result<T>> {
    await this.client.query("BEGIN");
    try {
      await this.client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["print-web:device-capacity"]);
      const count = await this.client.query<{ count: string }>("SELECT COUNT(*) AS count FROM devices");
      const maximum = Number(this.values.at(-1));
      if (Number(count.rows[0]?.count ?? 0) >= maximum) {
        await this.client.query("COMMIT");
        return d1Result<T>([], 0);
      }
      const response = await this.client.query(toPostgresPlaceholders(query), this.values);
      await this.client.query("COMMIT");
      return d1Result(response.rows as T[], response.rowCount ?? 0);
    } catch (error) {
      await this.client.query("ROLLBACK");
      throw error;
    }
  }

  async first<T = Record<string, unknown>>(): Promise<T | null>;
  async first<T = unknown>(colName: string): Promise<T | null>;
  async first<T>(colName?: string): Promise<T | null> {
    const result = await this.execute<Record<string, unknown>>();
    const row = result.results[0];
    if (!row) return null;
    return (colName ? row[colName] : row) as T;
  }

  all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.execute<T>();
  }

  run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.execute<T>();
  }

  async raw<T = unknown[]>(options: { columnNames: true }): Promise<[string[], ...T[]]>;
  async raw<T = unknown[]>(options?: { columnNames?: false }): Promise<T[]>;
  async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[] | [string[], ...T[]]> {
    const response = await this.client.query(toPostgresPlaceholders(this.sql), this.values);
    const rows = response.rows.map((row) => response.fields.map((field) => row[field.name])) as T[];
    return options?.columnNames ? [response.fields.map((field) => field.name), ...rows] : rows;
  }

  toJSON(): Record<string, unknown> {
    return { sql: this.sql, values: this.values };
  }
}

class PostgresSession implements D1DatabaseSession {
  constructor(private readonly database: PostgresDatabase) {}

  prepare(query: string): D1PreparedStatement {
    return this.database.prepare(query);
  }

  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    return this.database.batch<T>(statements);
  }

  getBookmark(): string | null {
    return null;
  }
}

export class PostgresDatabase implements D1Database {
  constructor(private readonly client: Client) {}

  prepare(query: string): D1PreparedStatement {
    return new PostgresStatement(this.client, query);
  }

  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    await this.client.query("BEGIN");
    const results: D1Result<T>[] = [];
    try {
      for (const statement of statements) {
        const postgresStatement = statement as PostgresStatement;
        let sql = postgresStatement.toJSON().sql as string;
        const values = postgresStatement.toJSON().values as unknown[];
        if (/\bchanges\(\)\s*=\s*1\b/i.test(sql)) {
          const changed = (results.at(-1)?.meta.changes ?? 0) === 1;
          sql = sql.replace(/\bchanges\(\)\s*=\s*1\b/gi, changed ? "TRUE" : "FALSE");
        }
        const response = await this.client.query(toPostgresPlaceholders(sql), values);
        results.push(d1Result(response.rows as T[], response.rowCount ?? 0));
      }
      await this.client.query("COMMIT");
      return results;
    } catch (error) {
      await this.client.query("ROLLBACK");
      throw error;
    }
  }

  async exec(query: string): Promise<D1ExecResult> {
    const started = performance.now();
    const result = await this.client.query(query);
    return { count: result.rowCount ?? 0, duration: performance.now() - started };
  }

  withSession(): D1DatabaseSession {
    return new PostgresSession(this);
  }

  async dump(): Promise<ArrayBuffer> {
    throw new Error("Database dump is not supported through the application connection.");
  }

  close(): Promise<void> {
    return this.client.end();
  }
}

export async function connectPostgres(connectionString: string): Promise<PostgresDatabase> {
  const client = new Client({ connectionString });
  await client.connect();
  return new PostgresDatabase(client);
}

function isDeviceCapacityInsert(sql: string): boolean {
  return /^\s*INSERT\s+INTO\s+devices\b/i.test(sql) &&
    /WHERE\s*\(\s*SELECT\s+COUNT\s*\(\s*\*\s*\)\s+FROM\s+devices\s*\)\s*</i.test(sql);
}

function rewriteClaimQuery(sql: string): string {
  const match = /^\s*UPDATE\s+print_jobs\s+([\s\S]*?)\s+WHERE\s+id\s*=\s*\(\s*SELECT\s+id\s+FROM\s+print_jobs([\s\S]*?)LIMIT\s+1\s*\)([\s\S]*?)RETURNING\s+\*\s*;?\s*$/i.exec(sql);
  if (!match || !/SET\s+status\s*=\s*'CLAIMED'/i.test(match[1])) return sql;

  const [, update, selection, conditions] = match;
  return `WITH candidate AS (
    SELECT id FROM print_jobs${selection}LIMIT 1 FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE print_jobs ${update}
    WHERE id = (SELECT id FROM candidate)${conditions}
    RETURNING *
  ) SELECT * FROM claimed`;
}
