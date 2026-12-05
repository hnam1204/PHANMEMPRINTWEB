import { describe, expect, it, vi } from "vitest";
import type { Client } from "pg";
import { PostgresDatabase } from "./postgres";

function databaseWith(query: ReturnType<typeof vi.fn>): PostgresDatabase {
  return new PostgresDatabase({ query } as unknown as Client);
}

describe("Postgres D1 compatibility adapter", () => {
  it("converts bind markers without changing question marks in string literals", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ value: "ok" }], rowCount: 1, fields: [] });
    const database = databaseWith(query);

    const value = await database.prepare("SELECT '?' AS literal, ? AS value").bind("ok").first<{ value: string }>();

    expect(value).toEqual({ value: "ok" });
    expect(query).toHaveBeenCalledWith("SELECT '?' AS literal, $1 AS value", ["ok"]);
  });

  it("keeps batched writes atomic and maps changes() from the preceding statement", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [], rowCount: null })
      .mockResolvedValueOnce({ rows: [{ id: "code" }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ label: "Printer" }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: null });
    const database = databaseWith(query);

    const [consumed, paired] = await database.batch([
      database.prepare("UPDATE pair_codes SET used_at = ? WHERE id = ? RETURNING id").bind(10, "code"),
      database.prepare("UPDATE devices SET printer_paired = 1 WHERE id = ? AND changes() = 1 RETURNING label").bind("device"),
    ]);

    expect(consumed.results).toEqual([{ id: "code" }]);
    expect(paired.results).toEqual([{ label: "Printer" }]);
    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      "BEGIN",
      "UPDATE pair_codes SET used_at = $1 WHERE id = $2 RETURNING id",
      "UPDATE devices SET printer_paired = 1 WHERE id = $1 AND TRUE RETURNING label",
      "COMMIT",
    ]);
  });

  it("rolls back a batch when a statement fails", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [], rowCount: null })
      .mockRejectedValueOnce(new Error("query failed"))
      .mockResolvedValueOnce({ rows: [], rowCount: null });
    const database = databaseWith(query);

    await expect(database.batch([database.prepare("DELETE FROM rate_limits WHERE key = ?").bind("test")]))
      .rejects.toThrow("query failed");
    expect(query.mock.calls.map(([sql]) => sql)).toEqual(["BEGIN", "DELETE FROM rate_limits WHERE key = $1", "ROLLBACK"]);
  });

  it("uses a row lock that skips a job already being claimed and preserves parameter indexes", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0, fields: [] });
    const database = databaseWith(query);
    const claim = `UPDATE print_jobs SET status = 'CLAIMED', attempt_count = attempt_count + 1, claimed_at = ?, lease_expires_at = ?
      WHERE id = (
        SELECT id FROM print_jobs
        WHERE host_id = ? AND status = 'QUEUED' AND expires_at > ? AND attempt_count < ?
        ORDER BY created_at, id LIMIT 1
      )
      AND EXISTS (SELECT 1 FROM printer_hosts WHERE id = ? AND token_hash = ? AND lease_expires_at > ?)
      RETURNING *`;

    await database.prepare(claim).bind(10, 20, "host-uuid", 10, 3, "host-uuid", "hash", 10).first();

    const statement = query.mock.calls[0][0] as string;
    expect(statement).toContain("FOR UPDATE SKIP LOCKED");
    expect(statement).toContain("WHERE host_id = $3");
    expect(statement).toContain("claimed_at = $1, lease_expires_at = $2");
  });

  it("serializes device-cap checks before inserting", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [], rowCount: null })
      .mockResolvedValueOnce({ rows: [], rowCount: null })
      .mockResolvedValueOnce({ rows: [{ count: "499" }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: "device" }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: null });
    const database = databaseWith(query);
    const insert = `INSERT INTO devices (id, label)
      SELECT ?, '' WHERE (SELECT COUNT(*) FROM devices) < ? RETURNING *`;

    const row = await database.prepare(insert).bind("device", 500).first<{ id: string }>();

    expect(row).toEqual({ id: "device" });
    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      "BEGIN",
      "SELECT pg_advisory_xact_lock(hashtext($1))",
      "SELECT COUNT(*) AS count FROM devices",
      "INSERT INTO devices (id, label)\n      SELECT $1, '' WHERE (SELECT COUNT(*) FROM devices) < $2 RETURNING *",
      "COMMIT",
    ]);
  });
});
