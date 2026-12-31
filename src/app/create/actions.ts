"use server";

import { creationDraftHref, freshCreationDraftHref } from "@/domain/creation-draft";
import { LEGAL_VERSION } from "@/domain/legal";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { requireQaAccess } from "@/lib/server/qa-access";
import { getContainer } from "@/services/container";
import { getCurrency } from "@/i18n/server";
import { createDraft, searchLevelTerms, selectPackage, selectWorlds } from "@/services/create-flow.service";
import { startCheckout } from "@/services/order.service";
import { arrivalForOrder } from "@/infra/analytics/arrival";
import { payPlusCheckoutHref } from "@/lib/payplus-frame";
import { newChildAgeAllowed } from "@/domain/child-appearance";
import { isSearchLevel, type SearchLevel } from "@/domain/search-level";
import { currentDraft } from "@/lib/server/current-draft";
import { currentUser, draftTokenFromCookie, setDraftCookie, requestHeaders } from "@/lib/server/session";
import { countCheckoutStep, countsCheckoutSteps } from "@/lib/server/checkout-steps";
import { LIMITS, rateLimit } from "@/lib/server/rate-limit";
import { getLocale } from "@/i18n/server";
import { flowError, type FlowError, type FlowResult } from "@/i18n/errors";
import { guardDb } from "@/lib/server/db-guard";
import { chooseDraftChild } from "@/services/family.service";
import { wizardDraftNeedsRestart } from "@/services/generation/image26-enrollment";
import { worldPurchaseDraftHref, worldPurchaseSignInHref } from "@/domain/world-purchase";
import { purchaseAllowedFor, purchaseLimitedToTesters, purchasingClosed, purchasingEnabled } from "@/lib/purchasing";

export type ActionResult = FlowResult;

/** Closed, or open only to named buyers and this visitor's session is not one of them. */
async function closedToVisitor(): Promise<boolean> {
  if (!purchasingEnabled()) return true;
  return purchaseLimitedToTesters() && !purchaseAllowedFor((await currentUser())?.email);
}

export async function saveNameAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  await requireQaAccess();
  if (await closedToVisitor()) return purchasingClosed();
  const c = getContainer();
  const name = String(formData.get("name") ?? "");
  const ageYears = Number(formData.get("ageYears"));
  const familyChildId = String(formData.get("familyChildId") ?? "") || null;
  const level = formData.get("searchLevel");
  if (!newChildAgeAllowed(ageYears)) return flowError("INVALID_CHILD_AGE", "בחרו את גיל הדמות במשחק, בין 4 ל־10.");
  let savedGameId: string | undefined;
  const requestedDraft = String(formData.get("draftGameId") ?? "") || undefined;
  const guarded = await guardDb(async () => {
  let [draft, user, locale, draftToken] = await Promise.all([
    formData.get("freshAdventure") === "1" ? null : currentDraft(requestedDraft, "creation"), currentUser(), getLocale(), draftTokenFromCookie(),
  ]);
  if (requestedDraft && !draft && formData.get("freshAdventure") !== "1") return flowError("DRAFT_NOT_FOUND", "הטיוטה לא נמצאה.");
  if (draft?.childProfileId && draft.familyChildId !== familyChildId) draft = null;
  // Three separate facts, all decided by the server before any draft or cookie:
  // whether this draft must answer (the server's terms, never the form), whether an
  // answer was sent, and whether that answer can be sold now. A sent Detectives
  // answer that cannot be sold is refused, never quietly dropped to Explorers; a
  // legacy form without the field keeps its legacy meaning.
  const terms = await searchLevelTerms(c, draft);
  const sent = typeof level === "string" && level !== "" ? level : null;
  let searchLevel: SearchLevel | undefined;
  if (sent !== null) {
    if (!isSearchLevel(sent)) return flowError("SEARCH_LEVEL_REQUIRED", "בחרו מגלים או בלשים.");
    if (sent === "detectives" && !terms.detectives) return flowError("SEARCH_LEVEL_UNAVAILABLE", "מסלול הבלשים עוד לא פתוח.");
    if (terms.allowedLevels && !terms.allowedLevels.includes(sent)) return flowError("SEARCH_LEVEL_UNAVAILABLE", "מסלול החיפוש אינו תואם לטיוטה הזאת.");
    searchLevel = sent;
  } else if (terms.asked) return flowError("SEARCH_LEVEL_REQUIRED", "בחרו מגלים או בלשים.");
  let token = draftToken;
  let gameId = draft?.id;
  if (!draft) {
    const created = await createDraft(c, user?.id ?? null, locale, { askSearchLevel: terms.asked, ...(searchLevel === undefined ? {} : { searchLevel }) });
    await setDraftCookie(created.draftToken);
    token = created.draftToken;
    gameId = created.gameId;
  }
    if (!gameId) return flowError("DRAFT_NOT_FOUND", "לא הצלחנו להתחיל טיוטה.");
    savedGameId = gameId;
    return chooseDraftChild(c.db, { gameId, actorId: user?.id ?? null, draftToken: token, familyChildId, name, ageYears, searchLevel });
  });
  if (!guarded.ok) return guarded;
  redirect(creationDraftHref("photo", savedGameId));
}

export async function choosePackageAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  await requireQaAccess();
  if (await closedToVisitor()) return purchasingClosed();
  const c = getContainer();
  const tier = String(formData.get("tier") ?? "");
  let savedGameId: string | undefined;
  const res = await guardDb(async () => {
    const draft = await currentDraft(String(formData.get("draftGameId") ?? "") || undefined, "creation");
    if (!draft) return flowError("DRAFT_NOT_FOUND", "הטיוטה לא נמצאה.");
    savedGameId = draft.id;
    return selectPackage(c, draft.id, tier);
  });
  if (!res.ok) return res;
  redirect(creationDraftHref("scenes", savedGameId));
}

export async function chooseScenesAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  await requireQaAccess();
  if (await closedToVisitor()) return purchasingClosed();
  const c = getContainer();
  const slugs = formData.getAll("scene").map(String);
  let savedGameId: string | undefined;
  const res = await guardDb(async () => {
    const draft = await currentDraft(String(formData.get("draftGameId") ?? "") || undefined, "creation");
    if (!draft) return flowError("DRAFT_NOT_FOUND", "הטיוטה לא נמצאה.");
    if (await wizardDraftNeedsRestart(c.db, draft)) redirect(freshCreationDraftHref(draft.id));
    savedGameId = draft.id;
    return selectWorlds(c, draft.id, slugs);
  });
  if (!res.ok) return res;
  redirect(creationDraftHref("checkout", savedGameId));
}

/** How one press of pay ended: an answer on the page, or a step elsewhere. `refused` is null only when the payment page opened. */
type CheckoutPress = { refused: string | null; answer: FlowError } | { refused: string | null; to: string; newDocument?: true };
const refusal = (answer: FlowError): CheckoutPress => ({ refused: answer.code, answer });

/** `checkoutPage` needs a new document: the frame policy of the payment page belongs to that document. */
export type CheckoutActionResult = { ok: true; checkoutPage: string } | FlowError;

export async function checkoutAction(_prev: CheckoutActionResult | null, formData: FormData): Promise<CheckoutActionResult> {
  await requireQaAccess();
  const press = await pressPay(formData).catch(async (error: unknown) => {
    await countPress(formData, "ERROR");
    throw error;
  });
  await countPress(formData, press.refused);
  if ("answer" in press) return press.answer;
  if (press.newDocument) return { ok: true, checkoutPage: press.to };
  redirect(press.to);
}

/** Counting never decides a payment: whatever goes wrong here, the press keeps its answer. */
async function countPress(formData: FormData, refused: string | null): Promise<void> {
  try {
    if (await countsCheckoutSteps()) countCheckoutStep({ kind: "pressed", first: formData.get("firstPress") === "1", refused });
  } catch (error) {
    console.warn("[checkout-steps] press not counted", { error: error instanceof Error ? error.name : "Error" });
  }
}

async function pressPay(formData: FormData): Promise<CheckoutPress> {
  if (await closedToVisitor()) return refusal(purchasingClosed());
  const h = await requestHeaders();
  const ip = h["x-forwarded-for"]?.split(",")[0]?.trim() || h["x-real-ip"] || "unknown";
  if (!rateLimit(`checkout:${ip}`, LIMITS.checkout.limit, LIMITS.checkout.windowMs).ok) {
    return refusal(flowError("TOO_MANY_REQUESTS", "יותר מדי ניסיונות. נסו שוב בעוד כמה דקות."));
  }
  const c = getContainer();
  const gameId = String(formData.get("gameId") ?? "") || undefined;
  const user = await currentUser();
  if (gameId && !user) return { refused: "SIGN_IN_REQUIRED", to: worldPurchaseSignInHref(worldPurchaseDraftHref(gameId, "checkout")) };
  const creationId = String(formData.get("draftGameId") ?? "") || undefined;
  if (gameId && creationId) return refusal(flowError("DRAFT_NOT_FOUND", "הטיוטה לא נמצאה."));
  const draft = await currentDraft(gameId ?? creationId, creationId ? "creation" : "world-purchase");
  if (!draft) return { refused: "DRAFT_NOT_FOUND", to: "/create" };
  if (!rateLimit(`checkout-draft:${draft.id}`, LIMITS.checkout.limit, LIMITS.checkout.windowMs).ok) {
    return refusal(flowError("TOO_MANY_REQUESTS", "יותר מדי ניסיונות. נסו שוב בעוד כמה דקות."));
  }
  if (formData.get("legalAccepted") !== "1" || formData.get("legalVersion") !== LEGAL_VERSION) {
    return refusal(flowError("TERMS_REQUIRED", "יש לאשר את תנאי השימוש ומדיניות הביטול לפני התשלום."));
  }
  const email = String(formData.get("email") ?? "");
  // Set only after the parent confirmed a refused address as typed; checkout honours it for that address alone.
  const keptEmail = String(formData.get("keptEmail") ?? "") || undefined;
  const currency = await getCurrency();
  const draftToken = await draftTokenFromCookie();
  const acquisition = arrivalForOrder(await headers(), await cookies());
  const res = await guardDb(() => startCheckout(c, { gameId: draft.id, email, currency, access: { draftToken, userId: user?.id ?? null }, legalVersion: LEGAL_VERSION, keptEmail, acquisition }));
  if (!res.ok) {
    if (res.code === "DRAFT_OUTDATED") return { refused: res.code, to: gameId ? worldPurchaseDraftHref(draft.id, "checkout") : creationDraftHref("checkout", draft.id) };
    return refusal(res);
  }
  const destination = c.payment.id === "payplus" ? payPlusCheckoutHref(res.orderId, res.checkoutUrl) : res.checkoutUrl;
  return { refused: null, to: destination, ...(destination !== res.checkoutUrl ? { newDocument: true as const } : {}) };
}
