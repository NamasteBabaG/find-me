import type { NextConfig } from "next";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { GA4_FRAME_CSP, GA4_FRAME_ORIGIN, GA4_FRAME_PATH } from "./src/infra/analytics/ga4";
import { PAYPLUS_CHECKOUT_PATH, PAYPLUS_FRAME_RETURN_SCRIPT, PAYPLUS_RETURN_ROUTE, payPlusFrameEnabled, payPlusFrameOrigin } from "./src/lib/payplus-frame";

const isDev = process.env.NODE_ENV !== "production";
const databaseSchemaTrace = /^postgres(ql)?:\/\//.test(process.env.DATABASE_URL ?? "")
  ? ["prisma/generated/schema.postgres.prisma"] : [];
// The wizard loads the face detector directly from /vendor/mediapipe in the
// browser. Keep the static files in public/ without copying them into functions.
const tracingExcludedDirectories = ["work", "storage", "assets", "output", "tmp", ".claude", "public/worlds", "public/scenes", "public/vendor/mediapipe"];
const refreshedCollectionArtPath = "content/adventures/wizard-refresh-art.json";
const collectionArtPath = "content/adventures/wizard-art.json";
const kingdomCollectionArtPath = "content/adventures/wizard-kingdom-art.json";
const kingdomDetectiveArtPath = "content/detectives/kingdom/source-v1.json";
const kingdomDetectiveArt = JSON.parse(readFileSync(kingdomDetectiveArtPath, "utf8")) as { boards: { path: string; sha256: string }[] };
if (kingdomDetectiveArt.boards.length !== 9 || new Set(kingdomDetectiveArt.boards.map(row=>row.path)).size !== 9 || kingdomDetectiveArt.boards.some(row=>!/^public\/scenes\/kingdom-[a-z0-9-]+-detectives-v1\/base\.webp$/.test(row.path) || !/^[a-f0-9]{64}$/.test(row.sha256))) throw Error("Nine hash-bound Kingdom Detective sources required");
const detectiveArtPath = "content/detectives/source-v1.json";
const detectiveArt = JSON.parse(readFileSync(detectiveArtPath, "utf8")) as { boards: { path: string; sha256: string }[] };
if (detectiveArt.boards.length !== 9 || new Set(detectiveArt.boards.map(row => row.path)).size !== 9
  || detectiveArt.boards.some(row => !/^public\/scenes\/journey-[a-z0-9-]+-detectives-v[1-9][0-9]*\/base\.webp$/.test(row.path)
    || !/^[a-f0-9]{64}$/.test(row.sha256))) throw new Error("Nine hash-bound child-free Detective sources required for tracing");
const collectionArt = JSON.parse(readFileSync(collectionArtPath, "utf8")) as { path: string }[];
if (collectionArt.length !== 9 || new Set(collectionArt.map(a => a.path)).size !== 9 || collectionArt.some(a => !/^public\/scenes\/adventure-[a-z0-9-]+\/base\.webp$/.test(a.path))) throw new Error("Nine child-free collection boards required");
const kingdomCollectionArt = JSON.parse(readFileSync(kingdomCollectionArtPath, "utf8")) as { path: string }[];
if (kingdomCollectionArt.length !== 9 || new Set(kingdomCollectionArt.map(a => a.path)).size !== 9 || kingdomCollectionArt.some(a => !/^public\/scenes\/(?:magic-[a-z0-9-]+|fairyforest)\/base\.webp$/.test(a.path))) throw new Error("Nine child-free kingdom collection boards required");
const tracingExcludes = [...tracingExcludedDirectories.map(directory => `./${directory}/**/*`),
  "./.env", "./.env.*", "./prisma/*.db", "./prisma/*.db-journal"];
const activeBoardCatalogPath = "content/board-conditioned-qa/catalog.json";
const activeBoardCatalog = JSON.parse(readFileSync(activeBoardCatalogPath, "utf8")) as {
  boards: { board: { path: string }; slots: { foreground: { path: string } }[] }[];
};
const activeBoardAssetPaths = activeBoardCatalog.boards.flatMap(board => [board.board.path, ...board.slots.map(slot => slot.foreground.path)]);
const localPatchArtPath = "content/local-patch-world/art.json";
const localPatchArt = JSON.parse(readFileSync(localPatchArtPath, "utf8")) as { renderSources: { path: string }[] };
const localPatchArtPaths = localPatchArt.renderSources.map(source => source.path);
if (localPatchArtPaths.length !== 9 || new Set(localPatchArtPaths).size !== 9
  || localPatchArtPaths.some(file => !activeBoardAssetPaths.includes(file)))
  throw new Error("Exactly nine safe non-personalized local-patch board paths required for tracing");
if (activeBoardCatalog.boards.length !== 9 || activeBoardAssetPaths.length !== 36 || new Set(activeBoardAssetPaths).size !== 36
  || activeBoardAssetPaths.some(file => !/^content\/board-conditioned-qa\/[A-Za-z0-9_-]+\/[a-z0-9-]+\/(board|foreground-[1-3])\.png$/.test(file)))
  throw new Error("Exactly36 safe active board-catalog PNG paths required for tracing");

/**
 * Content Security Policy.
 *
 * The app serves its art, sprites and fonts from this origin. Public visit
 * measurement has its own sandboxed document with a separate policy below.
 * So the policy is "self and nothing else", which is worth having even though
 * `script-src` has to allow inline: Next streams inline bootstrap scripts, and
 * nonces would mean opting every route out of static rendering. The main
 * policy allows first-party assets and the dedicated measurement frame.
 *
 * `img-src` allows data: and blob: because the photo step previews the parent's
 * file locally before it is ever uploaded.
 *
 * `'wasm-unsafe-eval'` lets the photo step compile WebAssembly: it finds the
 * child's face in the parent's own browser (MediaPipe, served from this origin)
 * so the picture never leaves the device before the parent confirms it. It
 * allows WebAssembly compilation only, not JavaScript eval, and it has to be on
 * every page: a policy belongs to the document, and the wizard reaches the
 * photo step by client-side navigation from wherever the visit began.
 */
const frameSources = `frame-src 'self' ${GA4_FRAME_ORIGIN}${GA4_FRAME_PATH}/`;
const privatePermissions = "camera=(), microphone=(), geolocation=()";
const payPlusReturnSource = `${PAYPLUS_RETURN_ROUTE}/:target([A-Za-z0-9_-]+)`;
const payPlusReturnScriptHash = createHash("sha256").update(PAYPLUS_FRAME_RETURN_SCRIPT).digest("base64");
const csp = [
  "default-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  frameSources,
  "object-src 'none'",
  "img-src 'self' data: blob:",
  "media-src 'self' data:",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${isDev ? " 'unsafe-eval'" : ""}`,
  `connect-src 'self'${isDev ? " ws: http://localhost:*" : ""}`,
  "upgrade-insecure-requests",
].join("; ");

const securityHeaders = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: privatePermissions },
  { key: "Content-Security-Policy", value: csp },
];

const nextConfig: NextConfig = {
  // A private pilot may run beside the user's existing dev server without
  // either process writing the other's Next build. Production cannot opt in.
  distDir: isDev && process.env.LOCAL_TWO_WORLD_PREVIEW === "1" ? ".next-two-worlds" : ".next",
  reactStrictMode: true,
  // A nested worktree is a complete app, not a monorepo package. Do not infer
  // its parent checkout as the trace root because another lockfile lives there.
  outputFileTracingRoot: __dirname,
  // Only child-free frozen world inputs. Private work/, uploads and pilot
  // imagery are never part of a deployment. Dynamic fs reads need tracing.
  outputFileTracingIncludes: {
    // Public Supabase CA. Prisma's generated Postgres schema resolves the
    // strict-TLS URL sslcert=../supabase-root-ca.crt from prisma/generated.
    "/*": ["prisma/supabase-root-ca.crt", ...databaseSchemaTrace, activeBoardCatalogPath, ...activeBoardAssetPaths, localPatchArtPath, ...localPatchArtPaths, collectionArtPath, refreshedCollectionArtPath, kingdomCollectionArtPath, detectiveArtPath, kingdomDetectiveArtPath].map(file => `./${file}`),
  },
  outputFileTracingExcludes: {
    // Local-only preview routes and Prisma's dotenv fallback otherwise cause
    // the tracer to collect private files that must NEVER ship in a function.
    // Historical patches retain their PNG sources. Collection releases verify
    // CDN WebPs by manifest hash; full-resolution art stays outside functions.
    // public/demo metadata stays local for the landing-page demo.
    "/*": tracingExcludes,
  },
  // Scene art and child sprites are served through our own asset route,
  // so we do not need remote image patterns yet.
  images: { unoptimized: true },
  experimental: {
    serverActions: { bodySizeLimit: "12mb" },
  },
  async headers() {
    return [
      { source: "/(.*)", headers: securityHeaders },
      // The name carries the picture's own hash, so the bytes behind it never change: keep it.
      { source: "/scenes/:board/:file((?:web|games|display-near60)-[0-9a-f]{16}\\.webp)", headers: [
        { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
      ] },
      { source: "/feedback/:path*", headers: [
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "Cache-Control", value: "private, no-store" },
        { key: "X-Robots-Tag", value: "noindex, nofollow" },
      ] },
      { source: `${GA4_FRAME_PATH}/:page`, headers: [
        { key: "Content-Security-Policy", value: GA4_FRAME_CSP },
        { key: "Referrer-Policy", value: "no-referrer" },
      ] },
      { source: payPlusReturnSource, headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
      ...(payPlusFrameEnabled() ? [
        { source: PAYPLUS_CHECKOUT_PATH, headers: [
          { key: "Content-Security-Policy", value: csp.replace(frameSources, `${frameSources} ${payPlusFrameOrigin()}`) },
          { key: "Permissions-Policy", value: `${privatePermissions}, payment=("${payPlusFrameOrigin()}")` },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "private, no-store" },
        ] },
        { source: payPlusReturnSource, has: [{ type: "header" as const, key: "sec-fetch-dest", value: "iframe" }], headers: [
          { key: "Content-Security-Policy", value: `default-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; script-src 'sha256-${payPlusReturnScriptHash}'` },
        ] },
      ] : []),
    ];
  },
};

export default nextConfig;
