import { beforeAll, beforeEach } from "vitest";
import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { testMigrations } from "../../.tmp/test-migrations";
import { setFileStorageOverride } from "./file-storage";
import { testFileStorage } from "./file-storage.test-support";

beforeAll(async () => {
  await applyD1Migrations(env.DB, [...testMigrations]);
  setFileStorageOverride(env, testFileStorage);
});

beforeEach(async () => {
  testFileStorage.clear();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM print_jobs"),
    env.DB.prepare("DELETE FROM sender_sessions"),
    env.DB.prepare("DELETE FROM printer_admin_attempts"),
    env.DB.prepare("DELETE FROM devices"),
    env.DB.prepare("DELETE FROM pair_codes"),
    env.DB.prepare("DELETE FROM rate_limits"),
    env.DB.prepare("DELETE FROM printer_hosts"),
    env.DB.prepare("UPDATE printer_lock SET host_name = NULL, token_hash = NULL, lease_expires_at = NULL, holder_device_id = NULL, holder_host = NULL, session_id = NULL WHERE singleton = 1"),
  ]);
});
