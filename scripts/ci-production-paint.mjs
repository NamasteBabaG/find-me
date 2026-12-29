import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const timeline = process.argv[2] === "--timeline";
export const PRODUCTION_PAINT_FILE = timeline ? "src/services/generation/__tests__/time-travel-worker.test.ts" : "src/services/generation/__tests__/image26-production-paint.test.ts";
const suite = "painting, reviews and delivery of a production world (enrollment steps 6 to 8)";

// Balance by observed local runtimes. The Giza refusal and transport cases
// run separately from the Tokyo window delivery and refusal cases.
const pairs = (...cases) => cases.flatMap(name => ["explorers","detectives"].map(level => "time worker " + level + " " + name));
const groups = timeline ? [
  [...pairs("spares","server","restart"),"time worker detectives guard-waits","refuses a re-pin after payment, a mixed selection, modified spare catalog and substituted birth authority"],
  [...pairs("refused","clean","busy"), "time worker detectives guard-server", "binds a time spare foreground to its claim and reviewed image / explorers"],
  [...pairs("timeout","dropped"),"time worker detectives guard-spares","time worker detectives deleteoff","binds a time spare foreground to its claim and reviewed image / detectives"],
] : [
  [
    "delivers a parked production game when its submitted sibling is expired",
    "resumes a paid last-hide hold by selecting the bound fabric shot and sends one ready mail with zero new provider calls (fabric-remnant)",
    "settles the explicit paid-source case giza-footwear-fail without repainting Giza",
    "settles the explicit paid-source case giza-footwear-transport without repainting Giza",
    "publishes the signed v3 primary in kingdom",
    "publishes the signed v3 primary in kingdom-second",
    "authenticates the first paint at publication on giza-compare",
    "keeps the fabric route reachable when a Giza hold has no footwear proof",
    "finishes the independent Tokyo spare before parking the rejected Giza spare on new drafts",
    "delivers the revised Sweet Workshop spare with its own foreground, hint and tap",
  ],
  [
    "asks the owner after losing a second painting and the one more try, then delivers the paid world",
    "delivers after a lost first review acknowledgement with one distinct retry and the full unknown reserve",
    "delivers a parked production game when its submitted sibling is available",
    "publishes the signed v3 primary in kingdom-restored",
    "authenticates the first paint at publication on paris-ranked-spare",
    "resumes a paid last-hide hold by selecting the bound fabric shot and sends one ready mail with zero new provider calls (giza-sleeve)",
    "refills an unused review slot with the next first paint in a pinned wide Kingdom Detectives world",
    "settles the explicit paid-source case giza-footwear without repainting Giza",
    "settles the explicit paid-source case giza-footwear-tokyo-fail without repainting Giza",
    "carries the second paint's confirmed identity correction into identity-spare",
    "deletes everything child-derived the engine wrote when the parent deletes a delivered production world",
  ],
  [
    "authenticates the first paint at publication on giza-ranked-spare",
    "publishes the signed v3 primary in journey",
    "authenticates the first paint at publication on sweet-ranked-spare",
    "alerts on a production identity capacity delay and lets two workers claim its funded retry only once",
    "paints, reviews, publishes and delivers a declined-then-paid production world, on granted routes only",
    "runs final-choice case deliver under production enrollment",
    "delivers both new spares with the camel path tap and hint without a recovery projection",
    "runs final-choice case wrong-child under production enrollment",
    "chooses between two finish-only refusals before using the Kingdom spare, then delivers the full game",
    "carries the second paint's confirmed identity correction into wrong-child-at-spare",
    "pauses painting with a named hold, and spends nothing, while the authority is withdrawn; resumes when it returns",
  ],
  [
    "protects a declined-then-paid world after paint loss plus second-look",
    "protects a declined-then-paid world after paint loss plus server",
    "protects a declined-then-paid world after paint loss plus rate",
    "protects a declined-then-paid world after paint loss plus replacement-look",
    "protects a declined-then-paid world after paint loss plus paint-503",
    "protects a declined-then-paid world after paint loss plus journey-12",
    "protects a declined-then-paid world after paint loss plus kingdom-12",
    "protects a declined-then-paid world after paint loss plus kingdom-13",
    "protects a declined-then-paid world after paint loss plus unproven",
  ],
  [
    "protects a declined-then-paid world after paint loss plus replacement-small",
    "protects a declined-then-paid world after paint loss plus replacement-glaring",
    "protects a declined-then-paid world after paint loss plus replacement-identity",
    "protects a declined-then-paid world after paint loss plus replacement-occupied",
    "protects a declined-then-paid world after paint loss plus replacement-noticeable",
    "protects a declined-then-paid world after paint loss plus replacement-spare-small",
    "protects a declined-then-paid world after paint loss plus replacement-both-wrong",
  ],
];
export const PRODUCTION_PAINT_SHARDS = groups.length;

const nameOf = title => timeline ? title : `${suite} > ${title}`;
const isProductionFile = file => typeof file === "string" && file.replaceAll("\\", "/").endsWith("/" + PRODUCTION_PAINT_FILE);
const sameNames = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function planProductionPaintShard(records, shard) {
  if (!Number.isInteger(shard) || shard < 1 || shard > PRODUCTION_PAINT_SHARDS)
    throw Error("Invalid production paint shard");
  if (!Array.isArray(records) || records.some(record => !isProductionFile(record?.file) || typeof record?.name !== "string" || !record.name.trim()))
    throw Error("Production paint inventory contains a foreign file or an unnamed case");
  const inventory = records.map(record => record.name);
  const assigned = groups.flat().map(nameOf);
  if (new Set(inventory).size !== inventory.length || new Set(assigned).size !== assigned.length)
    throw Error("Production paint inventory or assignments contain duplicate cases");
  if (!sameNames(inventory, assigned)) {
    const unassigned = inventory.filter(name => !assigned.includes(name));
    const missing = assigned.filter(name => !inventory.includes(name));
    throw Error(`Production paint assignments do not match Vitest. Unassigned: ${unassigned.join(", ")}. Missing: ${missing.join(", ")}.`);
  }
  const selected = groups[shard - 1].map(nameOf);
  // Vitest lists nested names with " > " but applies --testNamePattern to names joined with spaces.
  const executionNames = groups[shard - 1].map(title => timeline ? title : `${suite} ${title}`);
  const testNamePattern = `^(?:${executionNames.map(escapeRegex).join("|")})$`;
  return { shard, shards: PRODUCTION_PAINT_SHARDS, totalTests: inventory.length, selected, testNamePattern };
}

export function verifyProductionPaintResults(report, selected) {
  const files = report?.testResults;
  if (report?.success !== true || !Array.isArray(files) || files.length !== 1 || !isProductionFile(files[0]?.name))
    throw Error("Production paint did not report a successful run of the assigned file");
  const passed = files[0].assertionResults.filter(result => result.status === "passed")
    .map(result => [...result.ancestorTitles, result.title].join(" > "));
  if (!sameNames(passed, selected)) throw Error("Production paint did not pass every assigned case exactly once");
}

function main(args) {
  const listOnly = args.length === 1 && args[0] === "--list";
  const match = args.length === 2 && args[0] === "--shard" && /^(\d+)\/(\d+)$/.exec(args[1]);
  if (!listOnly && (!match || Number(match[2]) !== PRODUCTION_PAINT_SHARDS))
    throw Error(`Usage: node scripts/ci-production-paint.mjs --list | --shard <number>/${PRODUCTION_PAINT_SHARDS}`);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const vitest = path.join(root, "node_modules/vitest/vitest.mjs");
  const collect = extra => JSON.parse(execFileSync(process.execPath, [vitest, "list", PRODUCTION_PAINT_FILE, "--json", ...extra],
    { cwd: root, encoding: "utf8" }));
  const records = collect([]);
  const verifyCollection = plan => {
    const collected = collect(["--testNamePattern", plan.testNamePattern]).map(record => record.name);
    if (!sameNames(collected, plan.selected)) throw Error("Vitest did not collect the exact production paint shard");
    return plan;
  };
  if (listOnly) {
    const plans = Array.from({ length: PRODUCTION_PAINT_SHARDS }, (_, index) =>
      verifyCollection(planProductionPaintShard(records, index + 1)));
    console.log(JSON.stringify(plans, null, 2));
    return;
  }
  const plan = verifyCollection(planProductionPaintShard(records, Number(match[1])));
  console.log(JSON.stringify({ shard: plan.shard, shards: plan.shards, totalTests: plan.totalTests, selected: plan.selected }));
  const reportDirectory = mkdtempSync(path.join(tmpdir(), "findme-production-paint-"));
  const reportFile = path.join(reportDirectory, "report.json");
  try {
    const result = spawnSync(process.execPath, [vitest, "run", PRODUCTION_PAINT_FILE, "--maxWorkers=1", "--testNamePattern", plan.testNamePattern,
      "--reporter=default", "--reporter=json", `--outputFile.json=${reportFile}`], { cwd: root, stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) { process.exitCode = result.status ?? 1; return; }
    verifyProductionPaintResults(JSON.parse(readFileSync(reportFile, "utf8")), plan.selected);
  } finally {
    rmSync(reportFile, { force: true });
    rmdirSync(reportDirectory);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(timeline ? 3 : 2));
