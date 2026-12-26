import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import sharp from "sharp";

// Offline public artwork only. Light copies for the games after the journey.
// The player and the painter keep their own full-size pictures.
// --write prepares the copies; the default only verifies the bindings.
const write = process.argv.includes("--write");
const manifestPath = "content/board-games-art.json";
const WIDTH = 2560, RECIPE = "webp-games-2560/v1";
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const read = file => readFile(file, "utf8").then(JSON.parse);
const timelineOnly = write && process.argv.includes("--timeline-only");
const masters = [
  ...(await read("content/board-display-art.json")).map(row => ({ path: `public${row.source}`, sha256: row.sourceSha256 })),
  ...(await read("content/detectives/source-v1.json")).boards,
  ...(await read("content/detectives/kingdom/source-v1.json")).boards,
  ...(await read("content/time-travel/v1/explorers.json")).boards.map(b => b.source),
  ...(await read("content/time-travel/v1/detectives.json")).boards.map(b => b.source),
];
const existing = write && !timelineOnly ? [] : await read(manifestPath);
const rows = [];
sharp.cache(false); sharp.concurrency(2);
for (const master of masters) {
  const source = await readFile(master.path);
  if (sha(source) !== master.sha256) throw Error(`Canonical source drift: ${master.path}`);
  const meta = await sharp(source).metadata();
  const HEIGHT = Math.round(WIDTH * meta.height / meta.width);
  if (meta.width <= WIDTH || Math.abs(meta.width / meta.height - 16 / 9) > 0.002 || meta.hasAlpha) throw Error(`Unexpected board raster: ${master.path}`);
  const url = master.path.replace(/^public/, "");
  let row = existing.find(r => r.source === url);
  if (write && (!timelineOnly || url.startsWith("/scenes/time-"))) {
    const output = await sharp(source).resize(WIDTH, HEIGHT, { kernel: "lanczos3" }).webp({ quality: 74, effort: 5, smartSubsample: true }).toBuffer();
    const gamesSha256 = sha(output), games = `${path.posix.dirname(url)}/games-${gamesSha256.slice(0, 16)}.webp`;
    await writeFile(`public${games}`, output);
    row = { source: url, sourceSha256: master.sha256, sourceWidth: meta.width, sourceHeight: meta.height, recipe: RECIPE, games, gamesSha256, gamesBytes: output.length, width: WIDTH, height: HEIGHT };
  }
  const bytes = row && await readFile(`public${row.games}`);
  const made = bytes && await sharp(bytes).metadata();
  if (!row || row.recipe !== RECIPE || row.sourceSha256 !== master.sha256 || sha(bytes) !== row.gamesSha256 || bytes.length !== row.gamesBytes || made.width !== WIDTH || made.height !== HEIGHT) throw Error(`Missing or changed games copy: ${master.path}`);
  rows.push(row);
}
if (write) await writeFile(manifestPath, JSON.stringify(rows, null, 2) + "\n");
else if (existing.length !== rows.length) throw Error("Unbound games copy");
const worlds = Array.from({length: rows.length/9}, (_,i) => i*9).map(i => Math.round(rows.slice(i, i + 9).reduce((n, r) => n + r.gamesBytes, 0) / 1e5) / 10);
console.log(JSON.stringify({ verified: rows.length, megabytesPerWorld: worlds, largest: Math.max(...rows.map(r => r.gamesBytes)) }));
