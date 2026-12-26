import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import sharp from "sharp";

// Offline public artwork only. The copy a family downloads while playing: every pixel position kept, a third of the weight.
// Painting, review and saved games keep the canonical master. The near-lossless copies stay as the next choice.
// --write prepares the copies; the default only verifies the bindings.
const write = process.argv.includes("--write");
const manifestPath = "content/board-web-art.json", RECIPE = "webp-web-q90/v1", MIN_PSNR = 36;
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
sharp.cache(false); sharp.concurrency(2);

async function prepare(master) {
  const source = await readFile(master.path);
  if (sha(source) !== master.sha256) throw Error(`Canonical source drift: ${master.path}`);
  const { width, height, hasAlpha } = await sharp(source).metadata();
  if (hasAlpha) throw Error(`Unexpected board raster: ${master.path}`);
  const url = master.path.replace(/^public/, "");
  let row = existing.find(r => r.source === url);
  if (write && (!timelineOnly || url.startsWith("/scenes/time-"))) {
    const output = await sharp(source).webp({ quality: 90, effort: 6, smartSubsample: true }).toBuffer();
    // A board that would not get meaningfully lighter keeps the picture it has today.
    if (output.length > source.length * 0.85) return null;
    const [a, b] = await Promise.all([source, output].map(p => sharp(p).removeAlpha().raw().toBuffer()));
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += (a[i] - b[i]) ** 2;
    const psnr = Math.round(10 * Math.log10(255 ** 2 / (sum / a.length)) * 10) / 10;
    if (psnr < MIN_PSNR) throw Error(`Copy is not faithful enough (${psnr} dB): ${master.path}`);
    const webSha256 = sha(output), web = `${path.posix.dirname(url)}/web-${webSha256.slice(0, 16)}.webp`;
    await writeFile(`public${web}`, output);
    row = { source: url, sourceSha256: master.sha256, width, height, recipe: RECIPE, web, webSha256, sourceBytes: source.length, webBytes: output.length, psnr };
  }
  if (!row) return null;
  const bytes = await readFile(`public${row.web}`), made = await sharp(bytes).metadata();
  if (row.recipe !== RECIPE || row.sourceSha256 !== master.sha256 || row.psnr < MIN_PSNR || sha(bytes) !== row.webSha256 || bytes.length !== row.webBytes || made.width !== width || made.height !== height || made.hasAlpha) throw Error(`Missing or changed web copy: ${master.path}`);
  return row;
}

const rows = [];
for (let i = 0; i < masters.length; i += 4) rows.push(...(await Promise.all(masters.slice(i, i + 4).map(prepare))).filter(Boolean));
if (write) await writeFile(manifestPath, JSON.stringify(rows, null, 2) + "\n");
else if (existing.length !== rows.length) throw Error("Unbound web copy");
const mb = key => Math.round(rows.reduce((n, r) => n + r[key], 0) / 1e5) / 10;
console.log(JSON.stringify({ masters: masters.length, copies: rows.length, sourceMegabytes: mb("sourceBytes"), webMegabytes: mb("webBytes"), largest: Math.max(...rows.map(r => r.webBytes)), lowestPsnr: Math.min(...rows.map(r => r.psnr)) }));
