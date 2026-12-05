import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();
const config = await readFile(resolve(root, ".dev.vars"), "utf8").catch(() => "");
const databaseLine = config.split(/\r?\n/).find((line) => line.startsWith("DATABASE_URL="));
const databaseUrl = databaseLine?.slice("DATABASE_URL=".length).trim().replace(/^(["'])(.*)\1$/, "$2");

if (!databaseUrl) {
  throw new Error("Set DATABASE_URL in .dev.vars to a Neon pooled connection string before starting the local Worker.");
}

const wrangler = resolve(root, "node_modules/wrangler/bin/wrangler.js");
const child = spawn(process.execPath, [wrangler, "dev", "--local", "--ip", "127.0.0.1", "--port", "8787", "--var", "ENVIRONMENT:development"], {
  cwd: root,
  env: {
    ...process.env,
    CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: databaseUrl,
  },
  stdio: "inherit",
  windowsHide: true,
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal));
}

child.on("error", () => {
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
