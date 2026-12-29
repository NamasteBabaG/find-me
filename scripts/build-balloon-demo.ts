/** The public one-board demo: a child-free balloon-fair painting, the fictional
 * example girl in three hiding places and six things to collect.
 *
 * Offline packaging of finished, reviewed pictures. No provider calls, no
 * database and no customer picture. The input folder holds:
 *   final.png                 3840x2160 board without the child
 *   patch-<hide id>.png       512x768 return crop per hide, already on that board
 * npx tsx scripts/build-balloon-demo.ts <source-directory>
 * Then: refresh-hero-found.ts --apply, prepare-transformation-preview.ts --apply, build-passport-demo.ts
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import identity from "../content/demo/beach-v1-assets.json";
import { attachAdventureBook } from "../src/domain/adventure/compose";
import { ReadyAdventureBoardSchema, type AdventureCatalog } from "../src/domain/adventure/content";
import { LocalPatchBoardSchema, assertPlaceable } from "../src/domain/scene/local-patch-hides";
import { threeBoardConfig, type ReviewedChildGeometry } from "./lib/adventure-three-config";

const BOARD = { width: 3840, height: 2160 };
const CROP = { width: 512, height: 768 };
const SLUG = "balloon-fair";
const SCENE_DIR = "/scenes/demo-balloons-v1";
const PATCH_DIR = "/demo/balloons-v1";
/** 75% of the size at this quality keeps the crowded painting and its three hides under 1.5 MB. */
const DISPLAY_QUALITY = 58;

const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const text = (en: string, he: string) => ({ en, he });
const rect = (x: number, y: number, w: number, h: number) => ({ x: x / BOARD.width, y: y / BOARD.height, w: w / BOARD.width, h: h / BOARD.height });

/** Child bounds inside the crop, read off the finished pictures. */
const HIDES: Array<{ id: string; targetId: string; left: number; top: number; child: ReviewedChildGeometry; hint: { en: string; he: string } }> = [
  { id: "noa-fish", targetId: "pelican", left: 890, top: 740, child: { x: 218, y: 64, w: 222, h: 533, headX: 362, headY: 190 },
    hint: text("Who is feeding the pelican?", "מי מאכיל את השקנאי?") },
  { id: "noa-cloud", targetId: "whale", left: 2860, top: 60, child: { x: 138, y: 155, w: 244, h: 411, headX: 248, headY: 218 },
    hint: text("Look up, just above the big blue whale.", "הסתכלו למעלה, ממש מעל הלווייתן הכחול") },
  { id: "noa-bubbles", targetId: "bubbles", left: 1510, top: 1392, child: { x: 77, y: 123, w: 290, h: 474, headX: 248, headY: 200 },
    hint: text("Look beside the dog who loves bubbles.", "חפשו ליד הכלב שאוהב בועות") },
];

const FINDS = [
  { id: "ship-bottle", name: text("Ship in a bottle", "ספינה בבקבוק"), hint: text("It is resting on a shelf by the pancakes.", "נחה על מדף ליד הפנקייקים"),
    story: text("A tiny ship that dreams of sailing the clouds.", "ספינה קטנטנה שחולמת להפליג בין העננים."), box: [213, 664, 199, 100], rarity: "common", difficulty: 1 },
  { id: "bath-duck", name: text("Yellow duck", "ברווז צהוב"), hint: text("Follow the soap bubbles.", "לכו בעקבות בועות הסבון"),
    story: text("Afraid of heights, but never says no to bubbles.", "קצת פחד גבהים, אבל לבועות תמיד אומרים כן."), box: [1375, 1672, 87, 90], rarity: "common", difficulty: 1 },
  { id: "watering-can", name: text("Red watering can", "משפך אדום"), hint: text("Who waters a garden in the sky?", "מי משקה גינה בשמיים?"),
    story: text("It makes the smallest rain in the whole sky.", "ממנו יורד הגשם הכי קטן בשמיים."), box: [3457, 1493, 170, 118], rarity: "common", difficulty: 1 },
  { id: "brass-key", name: text("Brass key", "מפתח פליז"), hint: text("It hangs on a wooden post.", "תלוי על עמוד עץ"),
    story: text("Nobody remembers which balloon it opens.", "איש כבר לא זוכר איזה כדור פורח הוא פותח."), box: [1417, 1100, 57, 186], rarity: "rare", difficulty: 2 },
  { id: "striped-sock", name: text("Striped sock", "גרב פסים"), hint: text("Look around the kite makers' bench.", "חפשו סביב השולחן של בוני העפיפונים"),
    story: text("The other one flew away with the wind.", "הגרב השני עף עם הרוח."), box: [3230, 1075, 111, 128], rarity: "rare", difficulty: 2 },
  { id: "paper-crane", name: text("Purple paper crane", "עגור נייר סגול"), hint: text("Where does the music come out?", "מאיפה יוצאת המוזיקה?"),
    story: text("It stopped to listen to the organ.", "עצר לרגע להקשיב לעוגב."), box: [935, 43, 127, 82], rarity: "epic", difficulty: 3 },
] as const;

async function main() {
  const source = process.argv[2];
  if (!source) throw new Error("Pass the folder with final.png and the three patch files");
  mkdirSync(`public${SCENE_DIR}`, { recursive: true });
  mkdirSync(`public${PATCH_DIR}`, { recursive: true });
  const read = async (name: string, size: { width: number; height: number }) => {
    const file = path.join(source, name), meta = await sharp(file).metadata();
    if (meta.width !== size.width || meta.height !== size.height) throw new Error(`Unexpected size: ${name}`);
    return sharp(file).removeAlpha().webp({ lossless: true, effort: 6 }).toBuffer();
  };
  const [base, ...patches] = await Promise.all([read("final.png", BOARD), ...HIDES.map(hide => read(`patch-${hide.id}.png`, CROP))]);
  const art = `${SCENE_DIR}/base.webp`, artSha256 = hash(base!);
  writeFileSync(`public${art}`, base!);
  await sharp(base).resize(960, 540).webp({ quality: 82, effort: 6 }).toFile(`public${SCENE_DIR}/thumb.webp`);
  const patchUrls = Object.fromEntries(HIDES.map((hide, i) => {
    const url = `${PATCH_DIR}/${hash(patches[i]!)}.webp`;
    writeFileSync(`public${url}`, patches[i]!);
    return [hide.id, url];
  }));

  const board = LocalPatchBoardSchema.parse({
    board: SLUG, art: `public${art}`, ground: "wooden decks in the sky", sittable: false,
    hides: HIDES.map(({ id, targetId, left, top, child, hint }) => ({ id, targetId, left, top, pose: "standing", hint, mask: { left: child.x, top: child.y, width: child.w, height: child.h } })),
  });
  assertPlaceable(board, BOARD);
  const first = HIDES[0]!;
  const plan = ReadyAdventureBoardSchema.parse({
    boardSlug: SLUG, worldSlug: "adventure-trail", name: text("The balloon fair", "יריד הכדורים הפורחים"), plannedHides: 3, collectionUi: "guided-v1", status: "ready", sceneVersion: 1,
    direction: {
      orientation: "landscape", aspect: "16:9", spread: "activity-across-width-and-height", perspective: "shallow", scaleTreatment: "similar-size-people",
      illustration: "storybook-hand-drawn", identityPrecedence: "reference-face-hair-age",
      locationCues: [text("One giant balloon", "כדור פורח ענק"), text("Wooden decks among the clouds", "רציפי עץ בין העננים")],
      microStories: [text("Riding in pelican taxis", "נוסעים במוניות שקנאים"), text("Washing a flying whale", "רוחצים לווייתן מעופף"), text("Painting propellers", "צובעים מדחפים"), text("Making kites", "בונים עפיפונים")],
    },
    art: { base: art, sha256: artSha256, ...BOARD },
    personalZones: HIDES.map(hide => rect(hide.left, hide.top, CROP.width, CROP.height)),
    discoveries: FINDS.map(({ id, name, hint, story, box: [x, y, w, h], rarity, difficulty }) => ({
      id, name, hint, category: "object", rarity, difficulty, description: { kind: "story", text: story },
      visibleRect: rect(x, y, w, h), hitRect: rect(x + 3, y + 3, w - 6, h - 6), cardCrop: rect(x - 9, y - 9, w + 18, h + 18),
    })),
    postcard: { id: "balloon-fair-memory", title: text("My day in the clouds", "היום שלי בין העננים"), targetId: first.targetId,
      crop: rect(first.left + first.child.x - 279, first.top + first.child.y - 34, 780, 601) },
  });

  const catalog: AdventureCatalog = { version: 1, releaseId: "public-balloons-v1", boards: [plan] };
  const configs = Object.fromEntries((["en", "he"] as const).map(locale => {
    const he = locale === "he", name = he ? "נועה" : "Anna";
    const config = threeBoardConfig({ gameId: "demo", childName: name, avatarUrl: identity.avatar, patchUrls, composedAt: "2026-12-29T00:00:00.000Z",
      geometry: Object.fromEntries(HIDES.map(hide => [hide.id, hide.child])), boards: [board], catalog });
    config.locale = locale; config.styleVersion = "public-balloons-v1"; config.worlds = undefined;
    const scene = config.scenes[0]!;
    scene.name = plan.name[locale];
    scene.tagline = he ? "שלושה מחבואים ושש תגליות" : "Three hiding places and six discoveries";
    scene.celebration.completeText = he ? "מצאתם את שלושת המחבואים!" : "You found all three hiding places!";
    scene.collectible.name = plan.name[locale];
    scene.targets.forEach((target, i) => {
      target.mission = he ? `מצאו את ${name}` : `Find ${name}`;
      target.item = he ? `מחבוא ${i + 1}` : `Hiding place ${i + 1}`;
      target.success = [he ? "מצאתם אותי!" : "You found me!"];
      for (const slot of target.slots) slot.hintText = HIDES[i]!.hint[locale];
      target.spriteByVariant = { A: target.sprite };
    });
    return [locale, attachAdventureBook(config, catalog, [SLUG])];
  }));

  // What the home page downloads: the whole painting and its hides at 75%, one recipe.
  const light = async (sourceUrl: string, width: number, dir: string) => {
    const bytes = await sharp(`public${sourceUrl}`).resize(width * 3 / 4).webp({ quality: DISPLAY_QUALITY, effort: 6 }).toBuffer();
    const display = `${dir}/display-${hash(bytes).slice(0, 16)}.webp`;
    writeFileSync(`public${display}`, bytes);
    return { display, bytes: bytes.length };
  };
  const shownBoard = await light(art, BOARD.width, SCENE_DIR);
  const shownPatches = await Promise.all(Object.values(patchUrls).map(async url => ({ source: url, ...await light(url, CROP.width, PATCH_DIR) })));
  const json = (file: string, value: unknown) => writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
  json("content/demo/balloons-v1-plan.json", plan);
  json("content/demo/balloons-v1-game.json", configs);
  json("content/home/demo-board.json", { source: art, sourceSha256: artSha256, ...BOARD, display: shownBoard.display, patches: shownPatches.map(({ source: url, display }) => ({ source: url, display })) });
  // The share picture: the same painting, no child in it.
  await sharp(base).resize(1200, 630, { fit: "cover", position: "centre" }).jpeg({ quality: 74, mozjpeg: true }).toFile("public/og/balloon-fair.jpg");
  console.log(JSON.stringify({ artSha256, masterBytes: base!.length, homeBytes: shownBoard.bytes + shownPatches.reduce((n, p) => n + p.bytes, 0) }));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
