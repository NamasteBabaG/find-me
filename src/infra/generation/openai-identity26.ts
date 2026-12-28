import { isStorybookRender, type TimeRender } from "../../domain/generation/time-render";
import { storybookRepairDirection } from "../../domain/generation/identity-sheet-decision";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { validChildAge } from "../../domain/child-appearance";
import { CROP26, IDENTITY26 as pin, IMAGE26, usage26 } from "../../domain/generation/planner/image26";
import { FACE_CROP, validFaceSelection } from "../../domain/generation/child-image-policy";
import { DIRECT_IDENTITY26 } from "../../domain/generation/identity-recovery26";
import { ImageCapacityRefusal } from "../../domain/generation/image-capacity";
import { approvedTrialTransport, childImageEditGranted } from "./child-transport";
import { AVATAR_SIZE, avatarFromSheet } from "./avatar-cut";
import { characterPrompt } from "./character-prompt";
import { isSafeFixedSourceRequestId } from "./fixed-source-diagnostics";
import { boundedImageBase64, readImageResponse } from "./openai-image-response";
import { openAiCapacityTiming, verifiedOpenAiCapacity429 } from "./openai-capacity-response";
import type { CharacterInput, CharacterOutput, CropBox } from "./types";
import type { WorldImagePacer } from "./world-provider-scope";

export type Identity26Receipt = Readonly<{
  model: typeof IMAGE26;
  providerRequestId: string;
  usage: Record<string, number>;
  costMicroUsd: number;
  costCents: number;
}>;
type Failure = "INPUT" | "AUTHORITY" | "DEADLINE" | "TRANSPORT" | "HTTP" | "RESPONSE" | "MODEL"
  | "RECEIPT" | "REFUSAL" | "MISSING_PIXELS" | "SHEET";

/** No provider text, arbitrary headers, prompts, image bytes or upstream errors escape this boundary.
 * A verified bill survives an unusable image. Its presence never grants a retry. */
export class Identity26Error extends Error {
  constructor(readonly code: Failure, readonly receipt?: Identity26Receipt) {
    super("IMAGE26_" + code);
    this.name = "Identity26Error";
  }
}

type Settings = {
  transport?: typeof fetch;
  apiKey: string; quality: string; timeoutMs: number; budgetMs: number; limiter: Pick<WorldImagePacer, "take">;
};
const limit = 8 * 1024 * 1024;
const side = 1024;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

async function squarePng(bytes: Buffer) {
  if (!bytes.length || bytes.length > limit) throw new Identity26Error("SHEET");
  const image = sharp(bytes, { failOn: "warning", limitInputPixels: side * side });
  const meta = await image.metadata();
  if (meta.format !== "png" || meta.width !== side || meta.height !== side ||
      (meta.pages ?? 1) !== 1 || (meta.orientation ?? 1) !== 1) throw new Identity26Error("SHEET");
  return image.png().toBuffer(); // Force a complete decode and remove metadata.
}

/** Wizard coordinates refer to the upright photo. Cut inward before any resampling, so even a
 * fractional border cannot cause neighboring photo pixels to enter the authorized selection. */
async function photo(bytes: Buffer, box: CropBox | null, full: boolean) {
  const image = sharp(bytes, { failOn: "warning", limitInputPixels: 24_000_000 });
  const m = await image.metadata();
  if (!m.width || !m.height || (m.pages ?? 1) !== 1 || (m.orientation ?? 1) !== 1 ||
      !["png", "jpeg", "webp"].includes(m.format ?? "")) throw new Identity26Error("INPUT");
  if (!box && !full) throw new Identity26Error("INPUT");
  const { x, y, w, h } = box ?? { x: 0, y: 0, w: 1, h: 1 };
  if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 ||
      x + w > 1 || y + h > 1) throw new Identity26Error("INPUT");
  const left = Math.ceil(x * m.width), top = Math.ceil(y * m.height);
  const width = Math.floor((x + w) * m.width) - left, height = Math.floor((y + h) * m.height) - top;
  if (width < 1 || height < 1 || (!full && width === m.width && height === m.height)) throw new Identity26Error("INPUT");
  const cut = await image.extract({ left, top, width, height }).flatten({ background: "#fff" }).png().toBuffer();
  return sharp(cut).resize(side, side, { fit: "contain", background: "#fff" }).png().toBuffer();
}

/** Rotate first, round both edges inward and strip metadata. Invalid or
 * missing boxes must never widen to the whole photo on a retry. */
export async function selectedFacePng(bytes: Buffer, crop: unknown) {
  if (!validFaceSelection(crop)) throw new Identity26Error("INPUT");
  return photo(bytes, crop, false);
}

function repairPrompt(reason: string, face: boolean, render?: TimeRender): string {
  // Only known check names can enter the request. A free-text review can contain private text or instructions.
  const fields = ["identity", "age", "paintedStyle", "sheetLayout", "sourceFaceVisible", "facialVolume", "viewConsistency"];
  let issues: string[] = [];
  let focus: string | undefined;
  try {
    const report: unknown = JSON.parse(reason);
    if (isStorybookRender(render)) {
      const direction = storybookRepairDirection(report);
      if (direction) return direction;
    }
    const checks = isObject(report) && report.checks;
    if (isObject(checks)) issues = fields.filter(k => checks[k] === "fail" || checks[k] === "uncertain");
    if (face && isObject(report) && report.policy === DIRECT_IDENTITY26) {
      // Only literal instructions can reach the painter. Each replaces the
      // longer legacy repair sentence; the image count and bounds stay fixed.
      if (report.attempt === 4) focus = "outline and jaw";
      if (report.attempt === 5) focus = "eyes and spacing";
      if (report.attempt === 6) focus = "nose and smile";
    }
  } catch { /* Older repairs have no structured checks. */ }
  return (focus
    ? "\nRebuild directly from Image 1. Anchor the " + focus + " first. Preserve face geometry, hairline and age in all four views, then apply the same painted style. Keep the 2x2 layout."
    : "\nThis is a likeness-correction attempt. Correct the child's facial proportions, hairline and age while preserving " +
      "the illustrated style, one consistent identity across all views and the required 2x2 layout.") +
    (issues.length ? " Recheck these visual details: " + issues.join(", ") + "." : "");
}

async function requestForm(input: CharacterInput): Promise<FormData> {
  const contract = input.qaStyleContract;
  const face = input.faceCrop26 === FACE_CROP;
  const full = !face && contract?.version === pin.style;
  if (input.imageModel !== IMAGE26 || !contract || (face ? contract.version !== pin.style : !full && contract.version !== CROP26.style) ||
      full !== (input.allowFullSource26 === true) || !validChildAge(input.ageYears) ||
      !/^[a-f0-9]{64}$/.test(contract.catalogSha256) || !Buffer.isBuffer(input.styleRef) ||
      input.styleRef.length > limit || !Buffer.isBuffer(input.originalPhoto) || input.originalPhoto.length > 12 * 1024 * 1024) {
    throw new Identity26Error("INPUT");
  }
  const atlas = Buffer.from(input.styleRef);
  if (createHash("sha256").update(atlas).digest("hex") !== contract.atlasSha256) throw new Identity26Error("INPUT");
  const source = Buffer.from(input.originalPhoto), box = input.crop && { ...input.crop };
  const prompt = characterPrompt({ styled: true, ageYears: input.ageYears, qaStyleContractVersion: face ? CROP26.style : contract.version, render: contract.render })
    + (face && !contract.render ? "\nUse only the selected face in image 1 for likeness. Keep the child's cheek, forehead, nose, jaw, hairline and age consistent in every view. Use matte painted volume, not flat icons. Image 2 provides drawing style only." : "")
    + (input.identityRepair ? repairPrompt(input.identityRepair.reason, face, contract.render) : "");
  await squarePng(atlas); // Send the exact, hash-pinned board atlas after validating its raster.
  const form = new FormData();
  const append = (bytes: Buffer, name: string) =>
    form.append("image[]", new Blob([new Uint8Array(bytes)], { type: "image/png" }), name);
  form.append("model", pin.model);
  form.append("quality", pin.quality);
  form.append("complexity", pin.complexity);
  form.append("size", pin.size);
  form.append("output_format", "png");
  form.append("n", "1");
  form.append("prompt", prompt);
  append(face ? await selectedFacePng(source, box) : await photo(source, box, full), "photo.png");
  append(atlas, "style.png");
  if (full) append(await photo(source, null, true), "full-photo-context.png");
  return form;
}

function receiptFor(value: Record<string, unknown>, id: string | null): Identity26Receipt | undefined {
  const bill = usage26(value.usage);
  return bill && isSafeFixedSourceRequestId(id)
    ? { providerRequestId: id, model: IMAGE26, usage: bill.rawUsage,
        costMicroUsd: bill.amountMicroUsd, costCents: bill.amountMicroUsd / 10_000 } : undefined;
}

async function readResult(value: unknown, id: string | null, started: number): Promise<CharacterOutput> {
  if (!isObject(value)) throw new Identity26Error("RESPONSE");
  if (value.model !== undefined && value.model !== IMAGE26) throw new Identity26Error("MODEL");
  const receipt = receiptFor(value, id);
  const items = value.data;
  if (value.refusal != null || value.status === "refused" ||
      (Array.isArray(items) && items.some(item => isObject(item) && "refusal" in item))) {
    throw new Identity26Error("REFUSAL", receipt);
  }
  if (!receipt || receipt.costMicroUsd > pin.holdMicroUsd) throw new Identity26Error("RECEIPT", receipt);
  if (value.error != null || value.incomplete_details != null || (value.status !== undefined && value.status !== "completed") ||
      (value.size !== undefined && value.size !== pin.size) || (value.quality !== undefined && value.quality !== pin.quality) ||
      (value.complexity !== undefined && value.complexity !== pin.complexity) ||
      (value.output_format !== undefined && value.output_format !== "png") || !Array.isArray(items)) {
    throw new Identity26Error("RESPONSE", receipt);
  }
  // Only an unambiguous completion can be recorded as empty. A partial or refused result is never a loss proof.
  if (items.length === 0 && value.model === IMAGE26 && value.status === "completed" &&
      (value.created === undefined || (Number.isSafeInteger(value.created) && Number(value.created) >= 0)) &&
      Object.keys(value).every(k => ["created", "data", "usage", "model", "status", "size", "quality", "complexity", "output_format"].includes(k))) {
    throw new Identity26Error("MISSING_PIXELS", receipt);
  }
  if (items.length !== 1 || !isObject(items[0]) || items[0].error != null) throw new Identity26Error("RESPONSE", receipt);
  const encoded = items[0].b64_json;
  try {
    if (typeof encoded !== "string" || !boundedImageBase64(encoded, Math.ceil(limit / 3) * 4)) throw new Identity26Error("SHEET");
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.toString("base64") !== encoded) throw new Identity26Error("SHEET");
    const sheetPng = await squarePng(bytes), avatarPng = await avatarFromSheet(sheetPng, side);
    return { ...receipt, sheetPng, sheetWidth: side, sheetHeight: side,
      avatarPng, avatarWidth: AVATAR_SIZE, avatarHeight: AVATAR_SIZE, attempts: 1, durationMs: Date.now() - started };
  } catch { throw new Identity26Error("SHEET", receipt); }
}

async function bounded<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const timeout = new Promise<never>((_, reject) => {
    abort = () => reject(new Identity26Error("DEADLINE"));
    signal.addEventListener("abort", abort, { once: true });
  });
  try { return await Promise.race([work(), timeout]); }
  finally { signal.removeEventListener("abort", abort); }
}

/** Only the enrolled identity lifecycle may reserve this purchase. No retries, model changes or extra
 * images on repair. A timeout after dispatch leaves the outcome unknown until reconciled. */
export async function createIdentity26(input: CharacterInput, settings: Settings): Promise<CharacterOutput> {
  const started = Date.now(), authorize = input.beforeImageSend;
  const transport = settings.transport ?? fetch;
  if (!Buffer.isBuffer(input.originalPhoto)) throw new Identity26Error("INPUT");
  const source = Buffer.from(input.originalPhoto), face = input.faceCrop26 === FACE_CROP;
  const proof = { sourceSha256: createHash("sha256").update(source).digest("hex"),
    crop: input.crop && { ...input.crop }, ageYears: input.ageYears ?? null, atlasSha256: input.qaStyleContract?.atlasSha256 ?? "",
    catalogSha256: input.qaStyleContract?.catalogSha256 ?? "", ...(input.qaStyleContract?.render ? { render: input.qaStyleContract.render } : {}), repair: !!input.identityRepair };
  const deadline = Math.min(input.deadlineAt ?? Infinity, started + settings.budgetMs);
  if (typeof authorize !== "function") throw new Identity26Error("AUTHORITY");
  if (settings.quality !== pin.quality) throw new Identity26Error("INPUT");
  if (!Number.isSafeInteger(deadline) || deadline <= started || !Number.isSafeInteger(settings.timeoutMs) ||
      settings.timeoutMs <= 0) throw new Identity26Error("DEADLINE");
  let form: FormData;
  try { form = await requestForm({ ...input, originalPhoto: source }); }
  catch { throw new Identity26Error("INPUT"); }
  try { await settings.limiter.take(deadline); }
  catch { throw new Identity26Error("DEADLINE"); }
  const timeoutMs = Math.min(settings.timeoutMs, deadline - Date.now(), 2_147_483_647);
  if (timeoutMs < 1) throw new Identity26Error("DEADLINE");
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const authorized: unknown = await bounded(signal, () => authorize(proof));
    if (authorized !== undefined) throw new Identity26Error("AUTHORITY");
  } catch { throw new Identity26Error(signal.aborted ? "DEADLINE" : "AUTHORITY"); }
  if (signal.aborted || Date.now() >= deadline) throw new Identity26Error("DEADLINE");
  if (!settings.transport && (!face || input.allowFullSource26 ||
      form.getAll("image[]").length !== 2 || !(approvedTrialTransport(source) || childImageEditGranted(form))))
    throw new Identity26Error("AUTHORITY");
  const sent = performance.now();
  let response: Response;
  try {
    response = await bounded(signal, () => transport("https://api.openai.com" + pin.endpoint, {
      method: "POST", redirect: "error", cache: "no-store", body: form, signal,
      headers: { Authorization: "Bearer " + settings.apiKey, Accept: "application/json", "Accept-Encoding": "identity" },
    }));
  } catch { throw new Identity26Error(signal.aborted ? "DEADLINE" : "TRANSPORT"); }
  if (response.status !== 200 && response.status < 400) {
    void response.body?.cancel().catch(() => {});
    throw new Identity26Error("HTTP");
  }
  let result;
  try {
    result = await readImageResponse(response, { signal, started: sent, timeoutMs,
      maxBytes: 12 * 1024 * 1024, rejectDuplicateKeys: true });
  } catch { throw new Identity26Error(response.status === 200 ? "RESPONSE" : "HTTP"); }
  const requestId = response.headers.get("x-request-id");
  if (response.status !== 200) {
    if (input.deferCapacity && response.status === 429 && result.ok && verifiedOpenAiCapacity429(result.value).kind === "capacity") {
      const timing = openAiCapacityTiming(response.headers, Date.now());
      throw new ImageCapacityRefusal(timing.retryAfterMs ?? 0, timing.retryProhibited);
    }
    // A rejected edit can still be billed. A complete, model-confirmed receipt can settle it,
    // including an overrun, without granting either pixels or an empty-completion recovery.
    const receipt = result.ok && isObject(result.value) && result.value.model === IMAGE26
      ? receiptFor(result.value, requestId) : undefined;
    throw new Identity26Error("HTTP", receipt);
  }
  if (!result.ok) throw new Identity26Error(signal.aborted ? "DEADLINE" : "RESPONSE");
  return readResult(result.value, requestId, started);
}
