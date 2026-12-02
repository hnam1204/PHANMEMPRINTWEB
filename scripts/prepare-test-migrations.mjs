import { mkdir, writeFile } from "node:fs/promises";
import { readD1Migrations } from "@cloudflare/vitest-plugin";

const migrations = await readD1Migrations("migrations");
await mkdir(".tmp", { recursive: true });
await writeFile(
  ".tmp/test-migrations.ts",
  `export const testMigrations = ${JSON.stringify(migrations)};\n`,
  "utf8",
);
