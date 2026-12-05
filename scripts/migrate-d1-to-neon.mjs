import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Client } from "pg";

const root = process.cwd();
const targetUrl = process.env.DATABASE_URL_UNPOOLED ?? await readEnv("DATABASE_URL_UNPOOLED");
if (!process.argv.includes("--apply")) {
  throw new Error("Pass --apply to create the Neon schema and copy rows from the configured remote D1 database.");
}
if (!targetUrl) throw new Error("DATABASE_URL_UNPOOLED is required for schema changes and data migration.");
if (new URL(targetUrl).hostname.includes("-pooler")) {
  throw new Error("Schema migration requires the direct, unpooled Neon connection string.");
}

const tables = [
  ["sender_sessions", ["id", "token_hash", "host_name", "created_at", "expires_at"]],
  ["print_jobs", ["id", "sender_session_id", "idempotency_key", "payload_hash", "host_name", "file_key", "file_name", "content_type", "size_bytes", "copies", "paper_size", "orientation", "color_mode", "status", "attempt_count", "created_at", "expires_at", "claimed_at", "lease_expires_at", "file_deleted_at", "completed_at", "device_id"]],
  ["printer_lock", ["singleton", "host_name", "token_hash", "lease_expires_at", "holder_device_id", "holder_host", "session_id"]],
  ["printer_admin_attempts", ["address_hash", "failure_count", "window_started_at", "blocked_until"]],
  ["devices", ["seq", "id", "token_hash", "label", "auto_label", "os", "browser", "device_type", "printer_paired", "first_email", "first_seen", "last_seen", "cookie_expires_at", "cookie_refreshed_at"]],
  ["pair_codes", ["id", "code_hash", "created_by", "created_at", "expires_at", "used_at", "used_by_device"]],
  ["rate_limits", ["key", "count", "window_start", "locked_until"]],
];

const cli = resolve(root, "node_modules/wrangler/bin/wrangler.js");
const schema = await readFile(resolve(root, "migrations/postgres/0001_initial.sql"), "utf8");
const client = new Client({ connectionString: targetUrl });
await client.connect();

try {
  const existing = await client.query("SELECT to_regclass('public.sender_sessions') AS table_name");
  if (existing.rows[0].table_name) {
    const tablesInTarget = await client.query("SELECT COUNT(*)::int AS count FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ANY($1)", [tables.map(([name]) => name)]);
    if (tablesInTarget.rows[0].count !== tables.length) {
      throw new Error("The Neon target has a partial application schema; stop and inspect it before migrating.");
    }
  }

  const sourceRows = new Map();
  for (const [table, columns] of tables) {
    const rows = readD1Rows(cli, table, columns);
    sourceRows.set(table, rows);
  }

  await client.query("BEGIN");
  await client.query(schema);
  for (const [table, columns] of tables) {
    const rows = sourceRows.get(table);
    if (!rows.length) continue;
    const columnList = columns.map((column) => `"${column}"`).join(", ");
    const placeholders = columns.map((_, index) => `$${index + 1}`).join(", ");
    const insert = `INSERT INTO "${table}" (${columnList}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`;
    for (const row of rows) {
      await client.query(insert, columns.map((column) => row[column] ?? null));
    }
  }
  await client.query(`SELECT setval(pg_get_serial_sequence('devices', 'seq'), COALESCE((SELECT MAX(seq) FROM devices), 1), EXISTS (SELECT 1 FROM devices))`);
  for (const [table] of tables) {
    const actual = Number((await client.query(`SELECT COUNT(*)::int AS count FROM "${table}"`)).rows[0].count);
    const expected = sourceRows.get(table).length;
    if (actual !== expected) {
      throw new Error(`Row count mismatch for ${table}; import transaction rolled back.`);
    }
  }
  await client.query("COMMIT");

  const imported = {};
  for (const [table] of tables) {
    imported[table] = Number((await client.query(`SELECT COUNT(*)::int AS count FROM "${table}"`)).rows[0].count);
  }
  process.stdout.write(JSON.stringify({ status: "complete", copiedFromD1: Object.fromEntries([...sourceRows].map(([table, rows]) => [table, rows.length])), targetRows: imported }, null, 2) + "\n");
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  throw error;
} finally {
  await client.end();
}

function readD1Rows(executable, table, columns) {
  const sql = `SELECT ${columns.map((column) => `"${column}"`).join(", ")} FROM "${table}"`;
  const result = spawnSync(process.execPath, [executable, "d1", "execute", "epson-temp-print", "--remote", "--json", `--command=${sql}`], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) throw new Error(`Unable to read source D1 table ${table}.`);
  let output;
  try {
    output = JSON.parse(result.stdout);
  } catch {
    throw new Error(`D1 returned an unreadable result for ${table}.`);
  }
  const rows = output?.[0]?.results;
  if (!Array.isArray(rows)) throw new Error(`D1 returned an unexpected result for ${table}.`);
  return rows;
}

async function readEnv(key) {
  try {
    const content = await readFile(resolve(root, ".env.local"), "utf8");
    const line = content.split(/\r?\n/).find((entry) => entry.startsWith(`${key}=`));
    if (!line) return undefined;
    return line.slice(key.length + 1).trim().replace(/^(["'])(.*)\1$/, "$2");
  } catch {
    return undefined;
  }
}
