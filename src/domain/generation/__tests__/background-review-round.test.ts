import { describe, expect, it } from "vitest";
import {
  BACKGROUND_CANCEL_AFTER_MS, BACKGROUND_CREATE_GRACE_MS, BACKGROUND_REVIEW_ROUND_VERSION, LEAN_FLEX_CANCEL_AFTER_MS, backgroundCancelAfterMs,
  backgroundRoundOf, nextBackgroundStep, prospectiveBackgroundCancelPolicy, SINGLE_MEDIUM_FLEX_WAIT_VERSION, type BackgroundReviewEvent,
  expiredMediumResponse, BACKGROUND_REVIEW_TRANSPORT,
} from "../background-review-round";
import { leanReviewPolicy, singleMediumReviewPolicy, singleLowReviewPolicy, structuredMediumPolicy } from "../visual-review-policy";
import { KINGDOM_FLEX_OVERLOAD_COOLDOWN_MS, kingdomDefaultTailPeak, kingdomFlexCreateAllowed, kingdomFlexOverloaded, kingdomPaintLimit } from '../kingdom-generation';

const intent: BackgroundReviewEvent = { kind: "intent", intent: { version: BACKGROUND_REVIEW_ROUND_VERSION, roundId: "sbsynthetic", gameId: "game-synthetic",
  worldId: "game-synthetic:board-wizard", requestKey: `self-repair:board:newyork:${"a".repeat(64)}`, fingerprint: "a".repeat(64), bodySha256: "b".repeat(64),
  reserveMicroUsd: 66_000, binding: { hideId: "newyork-v12-1", variantId: "tva-synthetic", imageSha256: "c".repeat(64), geometrySha256: "d".repeat(64), identitySha256: "e".repeat(64) } } };
const T = 1_800_000_000_000;

describe("one background question, one create, polled by its id", () => {
  it.each(["flex", "default"] as const)("admits only a delayed confirmed missing %s response for the exact MEDIUM question", tier => {
    const policy = singleMediumReviewPolicy(tier), responseId = "resp_unavailable";
    const source = { ...intent.intent, policyVersion: policy.version };
    const submitted = { kind: "submitted", responseId, at: T } as const;
    const terminal = { kind: "outcome", state: "missing", providerStatus: "missing", responseId, at: T + 600_000 } as const;
    const round = backgroundRoundOf([{ kind: "intent", intent: source }, { kind: "claim", at: T }, submitted, terminal]);
    const request = { ...source, unknownReasons: [`${source.requestKey}: background response ${responseId} is no longer available; the charge is unknown and kept in full`] };
    const reply = { verdict: null, raw: null, usage: null, requestId: responseId, model: null, finishReason: null,
      wireFault: "timeout", costUnknown: true, policy, fingerprint: source.fingerprint, transport: BACKGROUND_REVIEW_TRANSPORT,
      backgroundState: "missing", responseId };
    expect(expiredMediumResponse(round, request, reply)).toBe(true);
    const structured = structuredMediumPolicy(tier, false);
    expect(expiredMediumResponse({ ...round, intent: { ...round.intent, policyVersion: structured.version } },
      request, { ...reply, policy: structured })).toBe(false);
    const authoredReviewBinding = "d".repeat(64);
    const exactRound = { ...round, intent: { ...round.intent, policyVersion: structured.version,
      binding: { ...round.intent.binding, authoredReviewBinding } } };
    const exactReply = { verdict: null, raw: null, usage: null, requestId: responseId, model: null, finishReason: null,
      wireFault: "timeout", costUnknown: true, policy: structured, fingerprint: source.fingerprint,
      transport: BACKGROUND_REVIEW_TRANSPORT, authoredReviewBinding, backgroundState: "missing", responseId };
    expect(expiredMediumResponse(exactRound, request, exactReply)).toBe(false);
    expect(expiredMediumResponse(exactRound, request, exactReply, true)).toBe(true);
    expect(expiredMediumResponse({ ...exactRound, intent: { ...exactRound.intent, binding: round.intent.binding } },
      request, { ...reply, policy: structured }, true)).toBe(false);
    for (const edit of [{ authoredReviewBinding: "f".repeat(64) }, { raw: "no" }, { usage: {} }, { verdict: false },
      { responseId: "resp_other" }, { costUnknown: false }]) {
      expect(expiredMediumResponse(exactRound, request, { ...exactReply, ...edit }, true)).toBe(false);
    }
    expect(expiredMediumResponse({ ...exactRound, terminal: { ...terminal, at: T + 599_999 } }, request, exactReply, true)).toBe(false);
    expect(expiredMediumResponse({ ...exactRound, cancelAt: T }, request, exactReply, true)).toBe(false);
    expect(expiredMediumResponse(exactRound, { ...request, unknownReasons: [] }, exactReply, true)).toBe(false);
    for (const edit of [{ terminal: null }, { submitted: null }, { cancelAt: T + 1 }, { terminal: { ...terminal, at: T + 599_999 } },
      { terminal: { ...terminal, responseId: "resp_other" } }, { terminal: { ...terminal, errorCode: "safety" } },
      { terminal: { ...terminal, state: "unpriced" as const } }, { terminal: { ...terminal, providerStatus: "failed" } }])
      expect(expiredMediumResponse({ ...round, ...edit }, request, reply)).toBe(false);
    for (const edit of [{ raw: "ok" }, { providerError: "refusal" }, { usage: {} }, { costUnknown: false }, { verdict: true },
      { requestId: "resp_wrong" }, { responseId: "resp_other" }, { transport: "other" }, { policy: singleLowReviewPolicy(tier) }])
      expect(expiredMediumResponse(round, request, { ...reply, ...edit })).toBe(false);
    for (const edit of [{ unknownReasons: [] }, { unknownReasons: [...request.unknownReasons, "duplicate"] }, { fingerprint: "0".repeat(64) },
      { worldId: "other" }, { gameId: "other" }, { requestKey: "other" }, { reserveMicroUsd: 1 }])
      expect(expiredMediumResponse(round, { ...request, ...edit }, reply)).toBe(false);
  });
  it('waits for a claimed review, then honors the Kingdom Flex cooldown without repricing a round', () => {
    const claim = { kind: 'claim', at: T } as const;
    const submitted = { kind: 'submitted', responseId: 'resp_kingdom_flex', at: T } as const;
    const failedAt = T + 1_000;
    const failed = { kind: 'outcome', state: 'unpriced', responseId: submitted.responseId, providerStatus: 'failed',
      at: failedAt, errorCode: 'server_is_overloaded' } as const;
    expect(kingdomFlexCreateAllowed([backgroundRoundOf([intent])], 'another', T)).toBe(true);
    expect(kingdomFlexCreateAllowed([backgroundRoundOf([intent, claim])], 'another', T)).toBe(false);
    const terminal = backgroundRoundOf([intent, claim, submitted, failed]);
    expect(kingdomFlexCreateAllowed([terminal], 'another', failedAt + KINGDOM_FLEX_OVERLOAD_COOLDOWN_MS - 1)).toBe(false);
    expect(kingdomFlexCreateAllowed([terminal], 'another', failedAt + KINGDOM_FLEX_OVERLOAD_COOLDOWN_MS)).toBe(true);
    expect(kingdomFlexCreateAllowed([backgroundRoundOf([intent, claim, submitted, { ...failed, errorCode: 'server_error' }])], 'another', failedAt)).toBe(true);
    expect(terminal.intent.reserveMicroUsd).toBe(66_000);
    expect(kingdomPaintLimit(1)).toBe(0);
    expect(kingdomPaintLimit(0)).toBe(1);
    expect(kingdomPaintLimit(0, 3)).toBe(3);
    expect(kingdomPaintLimit(1, 3)).toBe(0);
    expect(() => kingdomPaintLimit(0, 4)).toThrow();
  });
  it('only refills the share freed by Kingdom reviews, including a share narrowed by overload', () => {
    expect([0, 1, 2, 3, 4].map(owed => kingdomPaintLimit(owed, 3, true))).toEqual([3, 2, 1, 0, 0]);
    expect([0, 1, 2].map(owed => kingdomPaintLimit(owed, 2, true))).toEqual([2, 1, 0]);
    expect([0, 1, 2].map(owed => kingdomPaintLimit(owed, 1, true))).toEqual([1, 0, 0]);
    expect(() => kingdomPaintLimit(-1, 3, true)).toThrow('Invalid Kingdom review backlog');
  });
  it('stops v2 Flex creation after the first exact Flex overload without stopping polls or legacy creates', () => {
    const submitted = { kind: 'submitted', responseId: 'resp_kingdom', at: T } as const;
    const failed = { kind: 'outcome', state: 'unpriced', responseId: submitted.responseId, providerStatus: 'failed',
      errorCode: 'server_is_overloaded', at: T + 1_000 } as const;
    const round = (tier: 'flex' | 'default', code = 'server_is_overloaded', status = 'failed') => backgroundRoundOf([
      { ...intent, intent: { ...intent.intent, policyVersion: singleMediumReviewPolicy(tier).version } },
      { kind: 'claim', at: T }, submitted, { ...failed, errorCode: code, providerStatus: status },
    ]);
    const overload = round('flex'), muchLater = T + 80 * 60_000;
    expect(kingdomFlexOverloaded([overload])).toBe(true);
    expect(kingdomFlexCreateAllowed([overload], 'next', muchLater, true)).toBe(false);
    expect(kingdomFlexCreateAllowed([overload], 'next', muchLater)).toBe(true);
    expect(kingdomFlexOverloaded([round('default'), round('flex', 'server_error'), round('flex', 'server_is_overloaded', 'cancelled')])).toBe(false);
    const sent = backgroundRoundOf([intent, { kind: 'claim', at: T }, submitted]);
    expect(nextBackgroundStep(sent, T + 10)).toMatchObject({ step: 'poll', responseId: submitted.responseId });
    expect(overload.intent.reserveMicroUsd).toBe(66_000);
  });
  it('projects the serial Default tail with full reserve for the last required step', () => {
    expect(kingdomDefaultTailPeak(0, 0)).toBe(0);
    expect(kingdomDefaultTailPeak(0, 1)).toBe(250_000);
    expect(kingdomDefaultTailPeak(1, 0)).toBe(400_000);
    expect(kingdomDefaultTailPeak(2, 1)).toBe(659_411);
    expect(kingdomDefaultTailPeak(26, 1)).toBeGreaterThan(4_000_000);
    expect(() => kingdomDefaultTailPeak(26, 2)).toThrow(/invalid tail counts/);
  });
  it("waits twenty-five minutes only for newly marked single MEDIUM Flex intents, preserving historical deadlines", () => {
    const medium = singleMediumReviewPolicy("flex").version;
    expect(prospectiveBackgroundCancelPolicy(medium)).toBe(SINGLE_MEDIUM_FLEX_WAIT_VERSION);
    expect(prospectiveBackgroundCancelPolicy(singleLowReviewPolicy("flex").version)).toBeUndefined();
    expect(prospectiveBackgroundCancelPolicy(singleMediumReviewPolicy("default").version)).toBeUndefined();
    expect(backgroundCancelAfterMs({ policyVersion: medium })).toBe(LEAN_FLEX_CANCEL_AFTER_MS);
    const marked = { ...(intent as Extract<BackgroundReviewEvent, {kind:"intent"}>).intent,
      policyVersion: medium, cancelPolicy: SINGLE_MEDIUM_FLEX_WAIT_VERSION };
    const round = backgroundRoundOf([{kind:"intent",intent:marked},{kind:"claim",at:T},{kind:"submitted",responseId:"resp_patience",at:T}]);
    expect(nextBackgroundStep(round,T+LEAN_FLEX_CANCEL_AFTER_MS)).toMatchObject({cancelDue:false});
    expect(nextBackgroundStep(round,T+BACKGROUND_CANCEL_AFTER_MS)).toMatchObject({cancelDue:true});
    expect(() => backgroundCancelAfterMs({policyVersion:singleLowReviewPolicy("flex").version,cancelPolicy:SINGLE_MEDIUM_FLEX_WAIT_VERSION})).toThrow("cancel policy");
  });
  it("creates once, then only polls the known response, and cancels once past its deadline", () => {
    expect(nextBackgroundStep(backgroundRoundOf([intent]), T)).toEqual({ step: "create" });
    const submitted = backgroundRoundOf([intent, { kind: "claim", at: T }, { kind: "submitted", responseId: "resp_one", at: T }]);
    expect(nextBackgroundStep(submitted, T + 60_000)).toEqual({ step: "poll", responseId: "resp_one", cancelDue: false });
    expect(nextBackgroundStep(submitted, T + BACKGROUND_CANCEL_AFTER_MS)).toEqual({ step: "poll", responseId: "resp_one", cancelDue: true });
    const cancelled = backgroundRoundOf([intent, { kind: "claim", at: T }, { kind: "submitted", responseId: "resp_one", at: T }, { kind: "cancel", at: T + BACKGROUND_CANCEL_AFTER_MS }]);
    expect(nextBackgroundStep(cancelled, T + 2 * BACKGROUND_CANCEL_AFTER_MS)).toEqual({ step: "poll", responseId: "resp_one", cancelDue: false });
  });
  it("cancels a lean Flex question after ten minutes; a lean default-tier or historical question after twenty-five", () => {
    expect(LEAN_FLEX_CANCEL_AFTER_MS).toBe(10 * 60_000);
    expect(BACKGROUND_CANCEL_AFTER_MS).toBe(25 * 60_000);
    const asked = (policyVersion?: string) => {
      const named: BackgroundReviewEvent = { kind: "intent", intent: { ...(intent as Extract<BackgroundReviewEvent, { kind: "intent" }>).intent,
        ...(policyVersion === undefined ? {} : { policyVersion }) } };
      return backgroundRoundOf([named, { kind: "claim", at: T }, { kind: "submitted", responseId: "resp_one", at: T }]);
    };
    for (const role of ["scene-quality", "head-continuity"] as const) {
      const flex = asked(leanReviewPolicy(role, "flex").version), standard = asked(leanReviewPolicy(role, "default").version);
      expect(nextBackgroundStep(flex, T + LEAN_FLEX_CANCEL_AFTER_MS - 1)).toMatchObject({ cancelDue: false });
      expect(nextBackgroundStep(flex, T + LEAN_FLEX_CANCEL_AFTER_MS)).toMatchObject({ cancelDue: true });
      expect(nextBackgroundStep(standard, T + LEAN_FLEX_CANCEL_AFTER_MS)).toMatchObject({ cancelDue: false });
      expect(nextBackgroundStep(standard, T + BACKGROUND_CANCEL_AFTER_MS)).toMatchObject({ cancelDue: true });
    }
    expect(nextBackgroundStep(asked(), T + LEAN_FLEX_CANCEL_AFTER_MS)).toMatchObject({ cancelDue: false });
    // A name that is no lean policy keeps the historical deadline here; the sweep refuses such a record outright.
    expect(backgroundCancelAfterMs({ policyVersion: "visual-review-head-continuity-sol-high-background-flex/lean-v2" })).toBe(BACKGROUND_CANCEL_AFTER_MS);
  });
  it("waits for a claimed create within its grace, then records it lost; never a second create", () => {
    const claimed = backgroundRoundOf([intent, { kind: "claim", at: T }]);
    expect(nextBackgroundStep(claimed, T + 1_000)).toMatchObject({ step: "wait" });
    expect(nextBackgroundStep(claimed, T + BACKGROUND_CREATE_GRACE_MS)).toEqual({ step: "lost" });
    expect(nextBackgroundStep(backgroundRoundOf([intent, { kind: "claim", at: T }, { kind: "lost", reason: "no answer", at: T + 1 }]), T + 9e9)).toEqual({ step: "done" });
  });
  it("refuses a record that contradicts its own rules instead of repairing it", () => {
    expect(() => backgroundRoundOf([{ kind: "claim", at: T }])).toThrow();
    expect(() => backgroundRoundOf([intent, { kind: "submitted", responseId: "resp_one", at: T }])).toThrow();
    expect(() => backgroundRoundOf([intent, { kind: "claim", at: T }, { kind: "submitted", responseId: "resp_one", at: T },
      { kind: "outcome", state: "answered", responseId: "resp_two", providerStatus: "completed", at: T }])).toThrow();
    expect(() => backgroundRoundOf([intent, { kind: "claim", at: T }, { kind: "submitted", responseId: "resp_one", at: T },
      { kind: "lost", reason: "late", at: T }])).toThrow();
    expect(() => backgroundRoundOf([intent, { kind: "claim", at: T }, { kind: "claim", at: T + 1 }])).toThrow();
  });
});
