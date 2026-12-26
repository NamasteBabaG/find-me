"use strict";
// Local integration experiment only. Start a brand new disposable database on loopback
// from an existing Docker Desktop image. No application URL or credential is accepted.
const { strict: assert } = require("node:assert");
const { randomBytes } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
assert.equal(process.argv[2], "--offline");
assert.equal(process.cwd(), path.resolve(__dirname, "../.."));
const filter = process.argv[3] || "all";
assert.match(
  filter,
  /^(?:all|detectives-deleteoff|(?:explorers|detectives)-(?:clean|spares|refused|busy|server|timeout|restart|dropped|bindings))$/,
);
const prefix = path.join(require("node:os").tmpdir(), "findme-timeline-");
const out = fs.mkdtempSync(prefix);
const cwd = process.cwd();
for (const folder of [".", "prisma"])
  assert.ok(!fs.readdirSync(folder).some((n) => n.startsWith(".env") && n !== ".env.example"));
const env = {};
for (const [k, v] of Object.entries(process.env))
  if (
    /^(path|pathext|systemroot|windir|systemdrive|temp|tmp|comspec|os|number_of_processors|processor_architecture|userprofile|localappdata|appdata|programfiles)$/i.test(
      k,
    )
  )
    env[k] = v;
Object.assign(env, {
  TSX_DISABLE_CACHE: "1",
  npm_config_offline: "true",
  CHECKPOINT_DISABLE: "1",
  PRISMA_HIDE_UPDATE_MESSAGE: "true",
  PRISMA_GENERATE_SKIP_AUTOINSTALL: "true",
  NO_COLOR: "1",
});
function docker(...args) {
  return execFileSync("docker", ["--context", "desktop-linux", ...args], {
    env,
    cwd,
    timeout: 40_000,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  }).trim();
}
let started = "",
  stage = "preflight";
function node(...args) {
  return execFileSync(process.execPath, args, {
    cwd,
    env,
    timeout: 90_000,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}
async function main() {
  assert.equal(
    docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}"),
    "npipe:////./pipe/dockerDesktopLinuxEngine",
  );
  const pg = docker("image", "inspect", "postgres:16", "--format", "{{.Id}}");
  assert.match(pg, /^sha256:[a-f0-9]{64}$/);
  stage = "new local postgres";
  const password = randomBytes(32).toString("hex");
  env.POSTGRES_PASSWORD = password;
  started = docker(
    "run",
    "--detach",
    "--rm",
    "--pull=never",
    "-p",
    "127.0.0.1::5432",
    "--tmpfs",
    "/var/lib/postgresql/data:rw",
    "--env",
    "POSTGRES_PASSWORD",
    "--env",
    "POSTGRES_DB=fm_offline",
    pg,
  );
  assert.match(started, /^[0-9a-f]{64}$/);
  delete env.POSTGRES_PASSWORD;
  const port = docker("port", started, "5432/tcp").match(/^127\.0\.0\.1:(\d+)$/)?.[1];
  assert.ok(port);
  let live = false;
  for (let i = 0; i < 40; i++) {
    try {
      docker("exec", started, "pg_isready", "-h", "127.0.0.1", "-d", "fm_offline", "-U", "postgres");
      live = true;
      break;
    } catch {
      await sleep(500);
    }
  }
  assert.ok(live);
  env.DATABASE_URL =
    "postgresql://postgres:" +
    password +
    "@127.0.0.1:" +
    port +
    "/fm_offline?schema=fm_replay&connection_limit=1&connect_timeout=6";
  stage = "local guard";
  node("--require", "tsx/cjs", "scripts/guard-db-target.ts");
  // No writes into the shared worktree client. Only the isolated schema and
  // client inside this invocation's temporary directory are ever generated.
  const schema = path.join(out, "local.prisma");
  fs.writeFileSync(
    schema,
    fs
      .readFileSync("prisma/schema.prisma", "utf8")
      .replace('provider = "sqlite"', 'provider = "postgresql"')
      .replace('provider = "prisma-client-js"', 'provider = "prisma-client-js"\n  output = "./pg-client"'),
  );
  stage = "offline client generation";
  fs.cpSync(path.join(cwd, "node_modules/@prisma/client"), path.join(out, "node_modules/@prisma/client"), {
    recursive: true,
  });
  const prisma = (...args) =>
    execFileSync(process.execPath, [path.join(cwd, "node_modules/prisma/build/index.js"), ...args, "--schema", schema], {
      cwd: out,
      env,
      timeout: 120000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  prisma("generate");
  stage = "disposable schema";
  prisma("db", "push", "--skip-generate");
  env.FINDME_LOCAL_CLIENT = path.join(out, "pg-client");
  env.FINDME_TIMELINE_PG = "local-v1";
  env.FINDME_REPLAY_BASIS = require("./contract.json").basisCommit;
  env.FINDME_EGRESS_MARKER = path.join(out, "forbidden");
  env.NODE_OPTIONS = '--require="' + path.join(__dirname, "offline.cjs").replaceAll("\\", "/") + '"';
  const cfg = path.join(out, "vitest.config.mjs");
  const config = {
    test: { environment: "node", testTimeout: 30000 },
    resolve: {
      alias: {
        "@prisma/client": path.join(env.FINDME_LOCAL_CLIENT, "index.js").replaceAll("\\", "/"),
        "@": path.join(cwd, "src").replaceAll("\\", "/"),
      },
    },
  };
  fs.writeFileSync(cfg, "export default " + JSON.stringify(config));
  const [level, run] = filter.split("-");
  const pattern =
    run === "bindings"
      ? "binds a time spare .*" + level
      : filter === "all"
        ? "time worker|binds a time"
        : "time worker " + level + " " + run + "$";
  stage = "isolated PostgreSQL worker " + filter;
  const result = require("node:child_process").spawnSync(
    process.execPath,
    [
      "node_modules/vitest/vitest.mjs",
      "run",
      "--config",
      cfg,
      "src/services/generation/__tests__/time-travel-worker.test.ts",
      "--reporter=verbose",
      "-t",
      pattern,
    ],
    {
      cwd,
      env,
      encoding: "utf8",
      timeout: filter === "all" ? 14400000 : 1500000,
      maxBuffer: 5 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const log = String(result.stdout) + "\n" + String(result.stderr);
  for (const line of log
    .split(/\r?\n/)
    .filter((x) => /Time worker result|Time deletion|Tests  |FAIL|→ |Error| ❯ |Idle hold/.test(x))
    .slice(-30)) {
    console.log(
      line
        .replaceAll(password, "[redacted]")
        .replace(/postgresql:\/\/\S+/g, "[local]")
        .slice(0, 840),
    );
  }
  assert.equal(fs.existsSync(env.FINDME_EGRESS_MARKER), false);
  assert.equal(result.status, 0);
  assert.equal((log.match(/Time worker result/g) || []).length, filter === "all" ? 17 : run === "bindings" ? 0 : 1);
  console.log("PASS", filter, "offline loopback PostgreSQL");
}
main()
  .catch((err) => {
    console.error("FAIL", stage, err.code || err.status || "local runner");
    process.exitCode = 1;
  })
  .finally(() => {
    if (/^[0-9a-f]{64}$/.test(started)) docker("stop", "--time", "3", started);
    if (path.dirname(out) === path.dirname(prefix) && out.startsWith(prefix) && out.length > prefix.length)
      fs.rmSync(out, { recursive: true, maxRetries: 5, retryDelay: 300 });
  });
