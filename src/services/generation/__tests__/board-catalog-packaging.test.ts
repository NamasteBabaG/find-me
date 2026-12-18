import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile, access, rm, realpath } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { prepareCatalogPromotion, promoteCatalogRecoverably } from "../../../../scripts/promote-board-conditioned-catalog";
import { sha256Bytes } from "../fixed-sprite";
import nextConfig from "../../../../next.config";

const project = process.cwd(), temporary: string[] = [];
afterEach(async () => {
  for (const directory of temporary.splice(0)) {
    const actual = await realpath(directory), relative = path.relative(await realpath(tmpdir()), actual);
    if (relative.startsWith("..") || path.isAbsolute(relative) || !relative.startsWith("findme-packaging-test-")) throw new Error("Unsafe test cleanup target");
    await rm(actual, { recursive: true });
  }
});
const present = async (file: string) => { try { await access(file); return true; } catch { return false; } };

/**
 * These two are integration tests, not unit tests: between them they create and
 * move around two hundred real files and spawn two Node processes. The suite's
 * 20s default is sized for tests that touch no disk, and under the full run -
 * where a dozen workers compete for the same disk - this file reliably ran out
 * of it while finishing in a third of a second on its own. Declaring what the
 * tests actually are is the fix; shortening what they do would be a different
 * change, and they are testing file movement.
 */
const IO_TIMEOUT_MS = 90_000;

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "findme-packaging-test-")); temporary.push(root);
  await mkdir(path.join(root, "work"));
  const makeCatalog = async (revision: string, file: string) => {
    const boards = [];
    for (let i = 0; i < 9; i++) {
      const boardId = `board-${i}`, base = `content/board-conditioned-qa/${revision}/${boardId}`;
      await mkdir(path.join(root, base), { recursive: true });
      const image = async (name: string) => {
        const colour = sha256Bytes(Buffer.from(`${revision}/${boardId}/${name}`));
        const bytes = await sharp({ create: { width: 1, height: 1, channels: 3,
          background: { r: parseInt(colour.slice(0, 2), 16), g: parseInt(colour.slice(2, 4), 16), b: parseInt(colour.slice(4, 6), 16) } } }).png().toBuffer();
        const imagePath = `${base}/${name}.png`; await writeFile(path.join(root, imagePath), bytes);
        return { path: imagePath, sha256: sha256Bytes(bytes) };
      };
      const slots = [];
      for (let n = 1; n <= 3; n++) slots.push({ slot: { id: `slot-${n}`, pose: "standing", mode: "open", eye: { x: 40, y: 40 }, faceHeightPx: 20,
        window: { left: 0, top: 0, width: 100, height: 120 }, supportPointPx: { x: 40, y: 100 }, standingHeightPx: 70 },
        context: { left: 0, top: 0, width: 100, height: 120 }, originalPeople: { left: 1, top: 1, width: 20, height: 30 },
        poseDescription: "Natural standing pose", wardrobe: "Warm winter clothes", lighting: { key: "Diffuse sky light", fill: "Snow bounce light", shadows: "Blue snowy planes", exposure: "Same as nearby people" },
        foreground: await image(`foreground-${n}`), hintText: { he: "בחנות", en: "In the shop" } });
      boards.push({ boardId, sceneVersion: 1, board: await image("board"), slots });
    }
    const catalog = { version: "board-conditioned-qa-catalog/v1", revision, worldSlug: "journey", sourcePresentation: "local-composite/v5", boards };
    const bytes = Buffer.from(JSON.stringify(catalog)); await writeFile(path.join(root, file), bytes);
    return { catalog, bytes, sha256: sha256Bytes(bytes) };
  };
  const current = await makeCatalog("old-v2", "content/board-conditioned-qa/catalog.json");
  const staged = await makeCatalog("new-v4", "content/board-conditioned-qa/catalog-v4.json");
  return { root, current, staged, options: { workspaceRoot: root, stagedPath: "content/board-conditioned-qa/catalog-v4.json",
    archivePath: "work/catalog-packaging-archive-20260909/pre-v4", expectedCurrentSha256: current.sha256 } };
}

describe("recoverable child-free catalog packaging", () => {
  it("plans without moving files, then promotes36newassets and archives every old file without deletion", async () => {
    const f = await fixture(), plan = await prepareCatalogPromotion(f.options);
    expect(plan.current.assets).toHaveLength(36); expect(plan.staged.assets).toHaveLength(36);
    expect(await present(path.join(f.root, f.options.archivePath))).toBe(false);
    const result = await promoteCatalogRecoverably(f.options); expect(result.filesDeleted).toBe(0);
    expect(await readFile(path.join(f.root, "content/board-conditioned-qa/catalog.json"))).toEqual(f.staged.bytes);
    expect(await readFile(path.join(f.root, f.options.archivePath, "catalog.json"))).toEqual(f.current.bytes);
    expect(await present(path.join(f.root, "content/board-conditioned-qa/old-v2"))).toBe(false);
    for (const asset of plan.current.assets) expect(sha256Bytes(await readFile(path.join(f.root, f.options.archivePath, asset.path.replace("content/board-conditioned-qa/", ""))))).toBe(asset.sha256);
    expect(await present(path.join(f.root, f.options.archivePath, "PROMOTION_RESULT.json"))).toBe(true);
  }, IO_TIMEOUT_MS);
  it.each(["stale-approval", "modified-asset", "undeclared-file", "unsafe-archive", "already-used-archive", "shared-revision-directory"])("refuses%s without moving the active catalog", async defect => {
    const f = await fixture();
    if (defect === "stale-approval") f.options.expectedCurrentSha256 = "a".repeat(64);
    if (defect === "modified-asset") await writeFile(path.join(f.root, f.staged.catalog.boards[0]!.board.path), "changed");
    if (defect === "undeclared-file") await writeFile(path.join(f.root, "content/board-conditioned-qa/old-v2/keep-user-file.txt"), "not mine");
    if (defect === "unsafe-archive") f.options.archivePath = "../outside";
    if (defect === "already-used-archive") await mkdir(path.join(f.root, f.options.archivePath), { recursive: true });
    if (defect === "shared-revision-directory") {
      f.staged.catalog.boards[0]!.board = f.current.catalog.boards[0]!.board;
      await writeFile(path.join(f.root, f.options.stagedPath), JSON.stringify(f.staged.catalog));
    }
    await expect(promoteCatalogRecoverably(f.options)).rejects.toThrow();
    expect(await readFile(path.join(f.root, "content/board-conditioned-qa/catalog.json"))).toEqual(f.current.bytes);
    expect(await present(path.join(f.root, "content/board-conditioned-qa/old-v2"))).toBe(true);
  });
});

describe("active-catalog-only server traces", () => {
  it("adds only hash metadata for the second world while keeping public 4K CDN art out of functions", () => {
    const included = nextConfig.outputFileTracingIncludes!["/*"]!;
    expect(nextConfig.outputFileTracingExcludes!["/*"]).toContain("./public/vendor/mediapipe/**/*");
    for (const file of ["wizard-art.json", "wizard-refresh-art.json", "wizard-kingdom-art.json"])
      expect(included).toContain(`./content/adventures/${file}`);
    expect(included.filter(file => file.startsWith("./public/scenes/"))).toEqual([]);
    expect(new Set(included.filter(file => /^\.\/content\/board-conditioned-qa\/.+\.png$/.test(file))).size).toBe(36);
  });
  it("audit rejects a stale asset revision; filter removes it plusprivate paths without touching files", async () => {
    const f = await fixture();
    await promoteCatalogRecoverably(f.options);
    await writeFile(path.join(f.root, "next.config.ts"), "synthetic next configuration");
    const databaseCa = "prisma/supabase-root-ca.crt";
    const databaseSchema = "prisma/generated/schema.postgres.prisma";
    const clientSchema = "node_modules/.prisma/client/schema.prisma";
    const syntheticSchema = 'datasource db {\n provider = "postgresql"\n url = env("DATABASE_URL")\n}\nmodel Synthetic {\n id String @id\n}\n';
    for (const file of [databaseCa, databaseSchema, clientSchema]) await mkdir(path.dirname(path.join(f.root, file)), { recursive: true });
    // This is a public trust anchor, not a key or a customer fixture. Both
    // schema files are authored synthetic metadata; no client is generated.
    await writeFile(path.join(f.root, databaseCa), await readFile(path.join(project, databaseCa)));
    await writeFile(path.join(f.root, databaseSchema), syntheticSchema);
    await writeFile(path.join(f.root, clientSchema), syntheticSchema);
    const tlsPaths = [databaseCa, databaseSchema, clientSchema];
    const assets = f.staged.catalog.boards.flatMap(board => [board.board.path, ...board.slots.map(slot => slot.foreground.path)]);
    const stale = "content/board-conditioned-qa/stale-v1/board-0/board.png";
    await mkdir(path.dirname(path.join(f.root, stale)), { recursive: true }); await writeFile(path.join(f.root, stale), "unused old bytes");
    const privateFile = `${f.options.archivePath}/catalog.json`;
    const localPatchBoards: { board: string; base: string; sha256: string }[] = [];
    const renderSources: { board: string; path: string; sha256: string; pixelsSha256: string }[] = [];
    for (const board of ["sydney", "antarctica", "giza", "tokyo", "amazon", "greatwall", "marrakech", "newyork", "paris"]) {
      const base = `/scenes/${board}/local-patch-20260912/base.webp`;
      const source = f.staged.catalog.boards[localPatchBoards.length]!.board;
      const sourceBytes = await readFile(path.join(f.root, source.path));
      const bytes = await sharp(sourceBytes).webp({ lossless: true }).toBuffer();
      await mkdir(path.dirname(path.join(f.root, "public", base)), { recursive: true });
      await writeFile(path.join(f.root, "public", base), bytes);
      localPatchBoards.push({ board, base, sha256: sha256Bytes(bytes) });
      renderSources.push({ board, ...source, pixelsSha256: sha256Bytes(await sharp(sourceBytes).ensureAlpha().raw().toBuffer()) });
    }
    const localPatchManifest = "content/local-patch-world/art.json";
    await mkdir(path.dirname(path.join(f.root, localPatchManifest)), { recursive: true });
    await writeFile(path.join(f.root, localPatchManifest), JSON.stringify({ boards: localPatchBoards, renderSources }));
    const collectionManifest = "content/adventures/wizard-art.json";
    const collectionArt = [];
    for (const board of localPatchBoards) {
      const file = `public/scenes/adventure-${board.board}/base.webp`;
      await mkdir(path.dirname(path.join(f.root, file)), { recursive: true });
      await writeFile(path.join(f.root, file), await readFile(path.join(f.root, `public${board.base}`)));
      collectionArt.push({ path: file, sha256: board.sha256 });
    }
    await mkdir(path.dirname(path.join(f.root, collectionManifest)), { recursive: true });
    await writeFile(path.join(f.root, collectionManifest), JSON.stringify(collectionArt));
    const refreshedManifest = "content/adventures/wizard-refresh-art.json";
    await writeFile(path.join(f.root, refreshedManifest), JSON.stringify(collectionArt));
    const kingdomManifest = "content/adventures/wizard-kingdom-art.json";
    await writeFile(path.join(f.root, kingdomManifest), JSON.stringify(collectionArt));
    const detectiveManifests=["content/detectives/source-v1.json","content/detectives/kingdom/source-v1.json"];
    await mkdir(path.join(f.root,"content/detectives/kingdom"),{recursive:true});
    for(const file of detectiveManifests)await writeFile(path.join(f.root,file),JSON.stringify({boards:collectionArt}));
    const undeclaredPublic = "public/scenes/sydney/old-thumbnail.webp";
    await writeFile(path.join(f.root, undeclaredPublic), "not a declared painter input");
    const detector = ["vision_wasm_internal.js", "vision_wasm_internal.wasm"].map(name => `public/vendor/mediapipe/${name}`);
    await mkdir(path.join(f.root, "public/vendor/mediapipe"), { recursive: true });
    for (const file of detector) await writeFile(path.join(f.root, file), "static browser runtime");
    const tracePaths = [...tlsPaths, "content/board-conditioned-qa/catalog.json", ...assets, stale, privateFile,
      localPatchManifest, ...localPatchBoards.map(board => `public${board.base}`), undeclaredPublic, ...detector,
      collectionManifest, refreshedManifest, kingdomManifest, ...detectiveManifests, ...collectionArt.map(board => board.path)];
    const routes = [["api/health", tlsPaths], ["api/jobs/tick", tracePaths],
      ["api/jobs/worker", tracePaths], ["api/jobs/maintenance", tlsPaths]] as const;
    const routeEntry = (route: string) => path.join(f.root, ".next/server/app", route, "route.js");
    for (const [route, files] of routes) {
      const entry = routeEntry(route);
      await mkdir(path.dirname(entry), { recursive: true });
      await writeFile(entry, "export{};");
      await writeFile(`${entry}.nft.json`, JSON.stringify({ version: 1,
        files: files.map(file => path.relative(path.dirname(entry), path.join(f.root, file))) }));
    }
    const run = (script: string) => spawnSync(process.execPath, [path.join(project, "scripts", script)], { cwd: f.root, encoding: "utf8", windowsHide: true });
    const before = run("audit-board-catalog-tracing.mjs"); expect(before.status).toBe(1);
    expect(before.stdout).toContain("inactive board catalog revision");
    expect(before.stdout).toContain("browser face detector duplicated inside server function");
    expect(run("finalize-build-traces.mjs").status).toBe(0);
    for (const file of detector) expect(await readFile(path.join(f.root, file), "utf8")).toBe("static browser runtime");
    const after = run("audit-board-catalog-tracing.mjs"); expect(after.status).toBe(0);
    const result = JSON.parse(after.stdout);
    for (const trace of [result.jobs, result.worker]) expect(trace).toMatchObject({
      catalogFiles: 37, staleCatalogFiles: [], privateFiles: [], localPatchFiles: 10, collectionFiles: 3,
      detectiveFiles: 2, publicCdnFiles: 0, databaseCaTraced: true, databaseSchemaTraced: true,
    });
    expect(await present(path.join(f.root, stale))).toBe(true); expect(await present(path.join(f.root, privateFile))).toBe(true);
    expect(run("finalize-build-traces.mjs").stdout).toContain('"changed":0');
    // A CA file present in the build source cannot compensate for its absence
    // from a function. Nor can a CA-only closure preserve Prisma's generated
    // configDir; each of these routes must retain the source schema anchor.
    for (const [route] of routes) {
      const entry = routeEntry(route);
      const original = await readFile(`${entry}.nft.json`, "utf8");
      for (const [file, reason] of [[databaseCa, "database trust certificate missing"],
        [databaseSchema, "Postgres source schema directory missing"]]) {
        const missing = JSON.parse(original);
        missing.files = missing.files.filter((item: string) => path.resolve(path.dirname(entry), item) !== path.join(f.root, file!));
        await writeFile(`${entry}.nft.json`, JSON.stringify(missing));
        const rejected = run("audit-board-catalog-tracing.mjs");
        expect(rejected.status, rejected.stderr).toBe(1);
        expect(rejected.stdout).toContain(`${reason} from ${route}`);
        await writeFile(`${entry}.nft.json`, original);
      }
    }
    expect(run("audit-board-catalog-tracing.mjs").status).toBe(0);
    const entry = routeEntry("api/jobs/worker");
    const traced = JSON.parse(await readFile(`${entry}.nft.json`, "utf8"));
    traced.files = traced.files.filter((file: string) => path.resolve(path.dirname(entry), file) !== path.join(f.root, kingdomManifest));
    await writeFile(`${entry}.nft.json`, JSON.stringify(traced));
    const missingKingdom = run("audit-board-catalog-tracing.mjs");
    expect(missingKingdom.status).toBe(1);
    expect(missingKingdom.stdout).toContain("generation worker must trace all collection hash manifests");
  }, IO_TIMEOUT_MS);
});
