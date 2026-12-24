/** Offline release checks. Only --archive writes a private file. Never load
 * application settings, create a Prisma client or fetch missing art. */
import { createHash, X509Certificate } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = realpathSync(process.cwd());
const require = createRequire(import.meta.url);
const demand = ok => { if (!ok) throw Error('Invalid QA worker release'); };
function local(file) {
  const target = path.resolve(root, file);
  demand(target.startsWith(root + path.sep) && realpathSync(target) === target && statSync(target).isFile());
  return target;
}
const text = file => readFileSync(local(file), 'utf8');
const json = file => JSON.parse(text(file));

function checkLayout() {
  const catalog = json('content/board-conditioned-qa/catalog.json');
  const art = catalog.boards.flatMap(board => [board.board, ...board.slots.map(slot => slot.foreground)]);
  demand(catalog.boards.length === 9 && art.length === 36 && new Set(art.map(row => row.path)).size === 36);
  const seen = new Map();
  function verify(file, sha256, pattern) {
    demand(pattern.test(file) && /^[a-f0-9]{64}$/.test(sha256));
    if (!seen.has(file)) seen.set(file, createHash('sha256').update(readFileSync(local(file))).digest('hex'));
    demand(seen.get(file) === sha256);
  }
  for (const row of art)
    verify(row.path, row.sha256, /^content\/board-conditioned-qa\/[A-Za-z0-9_-]+\/[a-z0-9-]+\/(board|foreground-[1-3])\.png$/);
  const families = [
    ...['wizard-art', 'wizard-refresh-art', 'wizard-kingdom-art'].map(name => json('content/adventures/' + name + '.json')),
    json('content/detectives/source-v1.json').boards, json('content/detectives/kingdom/source-v1.json').boards,
  ];
  for (const family of families) {
    demand(family.length === 9 && new Set(family.map(row => row.path)).size === 9);
    for (const row of family) verify(row.path, row.sha256, /^public\/scenes\/[a-z0-9-]+\/base\.webp$/);
  }
  const legacy = json('content/local-patch-world/art.json');
  demand(legacy.boards.length === 9 && legacy.renderSources.length === 9);
  for (const row of legacy.boards)
    verify('public' + row.base, row.sha256, /^public\/scenes\/[a-z]+\/(refresh-20260907|local-patch-20260912)\/base\.webp$/);
  for (const row of legacy.renderSources) demand(seen.get(row.path) === row.sha256);
  const ca = new X509Certificate(readFileSync(local('prisma/supabase-root-ca.crt')));
  demand(ca.ca && ca.fingerprint256 === '80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA' &&
    Date.parse(ca.validTo) > Date.now());
  local('tsconfig.json');
  local('scripts/qa-generation-worker.ts');
  local('scripts/qa-sandbox-traffic-guard.py');
  local('scripts/qa-sandbox-supervisor-meter.cjs');
  local('src/services/generation/qa-generation-worker.ts');
  return [...seen.keys()];
}

// Use a reviewed commit only. Never walk the user's checkout for arbitrary
// public art, storage, local settings, build output, or dependency trees.
function archive(directory, files) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  demand(path.isAbsolute(directory));
  const target = realpathSync(directory);
  demand(statSync(target).isDirectory() && target !== root && !target.startsWith(root + path.sep));
  demand(git('status', '--porcelain', '--untracked-files=all') === '');
  const revision = git('rev-parse', '--verify', 'HEAD');
  demand(/^[a-f0-9]{40}$/.test(revision));
  const include = ['package.json', 'package-lock.json', 'tsconfig.json', 'prisma/schema.prisma',
    'prisma/supabase-root-ca.crt', 'scripts/prisma-generate.mjs', 'scripts/qa-generation-worker.ts',
    'scripts/qa-worker-host.mjs', 'scripts/qa-sandbox-traffic-guard.py', 'scripts/qa-sandbox-supervisor-meter.cjs',
    'deploy/qa-worker/findme-qa-worker.service', 'deploy/qa-worker/Dockerfile',
    ':(glob)src/**/*.ts', ':(glob)src/**/*.tsx', ':(exclude,glob)src/**/__tests__/**',
    ':(exclude,glob)src/**/*.test.*', ':(glob)content/**/*.ts', ':(glob)content/**/*.json', ':(exclude,glob)content/**/*.test.*',
    ':(glob)public/scenes/*/discoveries.draft.json', ...files];
  const fd = openSync(path.join(target, 'findme-qa-worker-' + revision + '.tar'), 'wx', 0o600);
  try {
    execFileSync('git', ['archive', '--format=tar', '--add-virtual-file=WORKER_REVISION:' + revision,
      revision, '--', ...include], { stdio: ['ignore', fd, 'pipe'] });
  } finally { closeSync(fd); }
}

function checkRuntime() {
  demand(process.versions.node.split('.')[0] === '24');
  const revision = text('WORKER_REVISION').trim();
  demand(/^[a-f0-9]{40}$/.test(revision) && process.env.APP_COMMIT === revision);
  demand(process.env.NODE_ENV === 'production' && process.env.APP_ENV === 'qa');
  if (process.env.VERCEL || process.env.FINDME_QA_DAEMON) {
    // The first hosted smoke test can only consume the dedicated mock schema.
    // Never start from site settings or make AI, payment or email calls.
    const e = process.env;
    demand(e.FINDME_QA_DAEMON === '1' && e.VERCEL === '1' && e.VERCEL_ENV === 'production' &&
      e.VERCEL_PROJECT_NAME === 'find-me-qa-worker' && /^prj_[a-zA-Z0-9]+$/.test(e.FINDME_QA_DAEMON_PROJECT_ID ?? '') &&
      e.VERCEL_PROJECT_ID === e.FINDME_QA_DAEMON_PROJECT_ID &&
      e.FINDME_QA_WORKER === 'simulation' && e.GENERATION_PROVIDER === 'mock' && e.EMAIL_PROVIDER === 'console' &&
      e.PAYMENT_PROVIDER === 'mock' && !e.OPENAI_API_KEY && !e.ANTHROPIC_API_KEY && !e.RESEND_API_KEY);
  }
  const packaged = text('prisma/generated/schema.postgres.prisma');
  const expected = text('prisma/schema.prisma').replace(/provider\s*=\s*"sqlite"/, 'provider = "postgresql"');
  const client = text('node_modules/.prisma/client/schema.prisma');
  demand(packaged === expected && /provider\s*=\s*"postgresql"/.test(client) &&
    client.replace(/\s/g, '') === expected.replace(/\s/g, ''));
  for (const name of ['tsx', '@prisma/client', 'next', 'sharp', 'zod']) require.resolve(name);
  demand(!!require('sharp').versions.vips);
}

try {
  const command = process.argv[2];
  demand(command === '--archive' ? process.argv.length === 4 :
    process.argv.length === 3 && (command === '--layout' || command === '--runtime'));
  if (command === '--runtime') checkRuntime();
  const files = checkLayout();
  if (command === '--archive') archive(process.argv[3], files);
  const kind = command === '--archive' ? 'archive-created' : command === '--layout' ? 'layout-verified' : 'runtime-verified';
  process.stdout.write(JSON.stringify({ kind, files: files.length }) + '\n');
} catch {
  process.stdout.write('{"kind":"host-check-failed"}\n');
  process.exitCode = 2;
}
