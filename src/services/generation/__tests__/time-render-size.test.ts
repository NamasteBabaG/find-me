import { createHash } from "node:crypto";
import { it, expect, vi } from "vitest";
import { timelineSize } from "../time-size-direction";
import { LOCAL_PATCH_RETURN_FEATHER } from "@/domain/scene/local-patch-return-region";
import { guidedFrameOverlay } from "@/domain/generation/guided-frame-recovery";
import { timeEntry } from "../../../../content/time-travel/registry";
import { installReleasedTimeTravel } from "../time-travel-bootstrap";
import { sourcePlacementCanonical } from "@/domain/scene/source-placement-release";
import { timelinePinOf, timeAction, timelineReceipt } from "../time-travel-runtime";
import { localPatchPrompt } from "../local-patch-prompt";
import { withNativeDetailRepair } from "../local-patch-render";
import { nativeDetailSubjectDirection } from "../native-detail-painter";
import { wholeSourceContextPrompt } from "../whole-source-context-prompt";
import { retainedRestylePrompt } from "../local-patch-restyle";
import { subjectPlanFor } from "@/domain/generation/subject-policy";
import { SUBJECT_PAINTER_V4, subjectRenderDirectionV4 } from "@/domain/generation/subject-painter";
import { guidedFrameGeometry } from "@/domain/generation/guided-frame-recovery";
import { placementGuideDirections, PLACEMENT_GUIDE_V2_VERSION } from "@/domain/generation/placement-guide";
import {
  planWholeSourceContext,
  WHOLE_SOURCE_CONTEXT_VERSION,
  type WholeSourceContextPlan,
} from "@/domain/scene/whole-source-context";
import * as age from "@/domain/child-appearance";
import { timeMeasurements, timeSize } from "@/domain/generation/time-size";
import {
  isSizedStorybook,
  sizedStorybookFor,
  TIME_RENDER,
  storybookFor,
  type TimeRender,
} from "@/domain/generation/time-render";
import { NATIVE_DETAIL_VERSION } from "@/domain/generation/native-detail";
import { characterPrompt } from "@/infra/generation/character-prompt";
import { softIdentityPrompt, SOFT_IDENTITY_POLICY_V2 } from "@/domain/generation/identity-sheet-decision";
import { localPatchJudgePrompt } from "../local-patch-judge";

function* prompts(version: 12 | 13, render: TimeRender | undefined, ages = [3, 5, 8, 10]) {
  const { family } = timeEntry(version)!;
  for (const slot of [null, "hide-1", "hide-2", "hide-3"]) {
    const picks = family.spares
      .filter((s) => s.profile.targetId === slot)
      .map((s) => ({ hideId: s.profile.hideId, sha256: s.sha256 }));
    for (const row of family.project(picks).rows.filter((r) => r.isSpare === !!slot)) {
      const h = row.hide,
        board = family.boards.find((b) => b.board === row.boardId)!;
      const child = row.contract.effective.child,
        source = row.contract.sourceNeighbors!.contract;

      let plan: WholeSourceContextPlan | undefined;
      try {
        plan = planWholeSourceContext(source, child);
      } catch (e) {
        if (!(e instanceof Error && /cannot fit|cannot invent|clipped/.test(e.message))) throw e;
      }
      const eligible = !!plan;
      // Exercise the text even when real context enlargement isn't authorized.
      // This centred synthetic canvas is never used for a purchase or a seal.
      if (!plan && isSizedStorybook(render)) {
        const offset = (r: typeof child) => ({ ...r, left: r.left + 128, top: r.top + 128 });
        plan = {
          version: WHOLE_SOURCE_CONTEXT_VERSION,
          source: source.source,
          boardId: row.boardId,
          hideId: h.id,
          sourceNeighborContractSha256: "synthetic",
          shipping: source.crop,
          provider: { left: 0, top: 0, width: 768, height: 1024 },
          shippingInProvider: { left: 128, top: 128, width: 512, height: 768 },
          child,
          providerChild: offset(child),
          returned: source.returnRect,
          providerReturn: offset(source.returnRect),
          providerHeads: [],
          sha256: "synthetic",
        };
      }
      for (const ageYears of ages) {
        const measuredTop = timelineSize(render, h.id, h.placement, ageYears)?.top;
        const frame = guidedFrameGeometry(child, source.returnRect, measuredTop).target;
        const guide = placementGuideDirections(child, source.returnRect, PLACEMENT_GUIDE_V2_VERSION, false, undefined, measuredTop);
        if (measuredTop !== undefined) {
          expect(guide).toContain("Cyan marks the safe whole-target frame " + JSON.stringify(frame));
          expect(guidedFrameOverlay(child, source.returnRect, measuredTop)).toContain(`x="${frame.left}" y="${frame.top}" width="${frame.width}" height="${frame.height}"`);
        }
        const input = {
          ground: board.ground,
          pose: h.pose,
          ageYears,
          hideId: h.id,
          render,
          contentVersion: version,
          paintRecipe: "scene-integration-v8" as const,
          subjectPainter: SUBJECT_PAINTER_V4,
          wardrobe: h.wardrobe ?? board.wardrobe,
          placement: h.placement,
          mask: frame,
        };
        const subject = nativeDetailSubjectDirection(
          {
            text: subjectRenderDirectionV4(subjectPlanFor(board, h.id), ageYears),
            photoPng: Buffer.from("synthetic"),
            photoSha256: "1".repeat(64),
            policySha256: "2".repeat(64),
            quality: "high",
            sha256: "3".repeat(64),
          },
          render,
        )!.text;
        const first = [localPatchPrompt(input), subject, guide].join("\n\n");
        const second = [
          localPatchPrompt({ ...input, repairChecks: ["ageAppropriate", "scaleRight", "styleMatch", "faceLikeness"] }),
          subject,
          guide,
        ].join("\n\n");
        const native = withNativeDetailRepair(
          second,
          {
            version: NATIVE_DETAIL_VERSION,
            sourceCropSha256: "4".repeat(64),
            rawSha256: "5".repeat(64),
            shippingSha256: "6".repeat(64),
            width: 512,
            height: 768,
          },
          render,
        );
        const whole =
          plan &&
          wholeSourceContextPrompt({
            render,
            plan,
            hide: h,
            ground: board.ground,
            ageYears,
            wardrobe: input.wardrobe!,
            subjectDirection: subject,
          });
        yield { h, ageYears, frame, slot, eligible, plan, first, second, native, whole };
      }
    }
  }
}

// Pre-change bytes from 4bb674b1. Legacy Journey and Kingdom have separate golden hashes in time-render.test.ts.
it.each([12, 13] as const)("keeps pre-size request fingerprints for every old timeline pin v%i", (version) => {
  installReleasedTimeTravel();
  const values = [undefined, TIME_RENDER, storybookFor(version), sizedStorybookFor(version)].map((render) => {
    const hash = createHash("sha256").update(JSON.stringify(timelineReceipt("baseline", version, render)));
    for (const { h, ageYears, first, second, native, whole } of prompts(version, render)) {
      const restyle = retainedRestylePrompt(
        { action: "restyle-retained", cause: "paint-style", protectedCore: h.mask } as Parameters<
          typeof retainedRestylePrompt
        >[0],
        render,
        { hide: h, age: ageYears },
      );
      hash.update(
        JSON.stringify([
          first,
          second,
          native,
          whole,
          restyle,
          localPatchJudgePrompt(h.id, { ageYears, render }, version),
          characterPrompt({ styled: true, ageYears, qaStyleContractVersion: "board-matched-identity/v6", render }),
          softIdentityPrompt(ageYears, "full-photo", SOFT_IDENTITY_POLICY_V2, render),
        ]),
      );
    }
    return hash.digest("hex");
  });
  expect(values).toEqual(
    version === 12
      ? [
          "591572cad41bc2f59bdf6dd1c7ceded6f3a4460c8c6805f67ab50b29ed6c45a7",
          "a2a21babb8fbc13d6d10f73958c58796d352b50be92e8cd6fdf5a7defe6967b4",
          "751b319302616691792c850b4980ddc7c9325eba405744efd124978bab4961e9",
          "439c66c076782bad274ed1c0636a48420621251b3f91374b2c043601f57e2c80",
        ]
      : [
          "740ce268587ac851d5071e13ef1d1a3adaafbbae66a6c39ac8344b89dac2f4ed",
          "f4e7f5086ae2215edb52a8b88b94dc762758f0413edfdac16773d854845b8455",
          "bb0c74be66e392b336af247ded42fe5983a8325e2d2adf3429f7b4d82849ac3d",
          "a683aa3b8ca94d82310290482f18f10c2d75e3c8708369fff4ef1874c9d70341",
        ],
  );
});

it.each([12, 13] as const)(
  "one size ruler across primary, spare, corrections and native contexts v%i",
  (version) => {
    installReleasedTimeTravel();
    const render = sizedStorybookFor(version)!;
    const level = version === 12 ? "explorers" : "detectives";
    const seal = timelineReceipt("pin", version, render);
    const read = (value: unknown) =>
      timelinePinOf(
        {
          actorId: null,
          actorType: "SYSTEM",
          entityType: "Game",
          entityId: "pin",
          action: timeAction,
          metaJson: sourcePlacementCanonical(value),
        },
        "pin",
      );
    expect(read(seal).render).toBe(render);
    expect(() => read({ ...seal, sizeSha256: "0".repeat(64) })).toThrow();
    expect(() => read({ ...seal, render: storybookFor(version) })).toThrow();
    expect(seal.sizeSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(seal.plateSha256).toBe(timelineReceipt("pin", version, storybookFor(version)).plateSha256);
    expect(() => timelineReceipt("pin", version === 12 ? 13 : 12, render)).toThrow();
    expect(age.validChildAge(12)).toBe(false);
    const real = age.validChildAge;
    // Offline stress case only. 12 is not a supported purchase or persisted age.
    const check = vi.spyOn(age, "validChildAge").mockImplementation((v): v is number => v === 12 || real(v));
    let rows = 0,
      contexts = 0;
    try {
      const ages = [3, 4, 5, 8, 10, 12];
      for (const { h, ageYears, frame, slot, eligible, first, second, native, whole, plan } of prompts(
        version,
        render,
        ages,
      )) {
        const key = h.id.split("-" + level)[0]!.slice(5);
        const record = timeMeasurements[level][key]![slot ? 3 : Number(h.targetId.at(-1)) - 1]!;
        const editorTop = h.returnRect!.top + LOCAL_PATCH_RETURN_FEATHER;
        const size = timeSize(record, frame, ageYears, editorTop);
        const { height, min, max, crown, support, seat, pose } = size;
        const label = [h.id, slot, ageYears].join("/");
        expect(crown, label).toBeGreaterThanOrEqual(frame.top + 8);
        expect(support, label).toBeLessThan(frame.top + frame.height);
        expect(crown + max, label).toBeLessThan(support);
        expect(frame.width, label).toBeGreaterThanOrEqual(Math.ceil(0.78 * max) + 4);
        expect(support - crown, label).toBeGreaterThanOrEqual(
          height * { standing: 3.35, bent: 2.9, folded: 2, "folded-hidden": 1.55, partial: 1.5 }[pose],
        );
        expect(frame.top, label).toBeGreaterThanOrEqual(editorTop);
        expect(frame.top, label).toBe(size.top);
        if (ageYears === 8) {
          const original = support - (support - record[0]) * height / record[1];
          if (key === "mammoth" && record[4] === undefined && record[5] !== undefined) {
            expect(crown).toBe(207);
          } else expect(Math.abs(crown - original), label).toBeLessThanOrEqual(0.35 * height);
        }
        if (/^Sit\b/i.test(h.placement!.support)) {
          expect(seat, label).toBeDefined();
          expect(seat!, label).toBeGreaterThan(crown + max);
          expect(seat!, label).toBeLessThanOrEqual(support);
          for (const prompt of [first, second, native, whole!]) {
            expect(prompt, label).toContain("Stay seated with the hips");
            expect(prompt, label).not.toContain("CROUCHING");
          }
        }
        const restyle = retainedRestylePrompt(
          { action: "restyle-retained", cause: "paint-style", protectedCore: h.mask } as Parameters<
            typeof retainedRestylePrompt
          >[0],
          render,
          { hide: h, age: ageYears },
        );
        for (const text of [first, second, native, restyle, ...(whole ? [whole] : [])]) {
          expect(text.match(/DEPTH RULER \(storybook-v3\)/g), label).toHaveLength(1);
          expect(text, label).toContain(`age ${ageYears}.`);
          expect(text, label).toContain(`crown-to-chin ${height} px (acceptable ${min}–${max} px)`);
          expect(text, label).toContain("Crown line y=" + crown);
          expect(text, label).toContain("y=" + support + ".");
          if (seat !== undefined) expect(text, label).toContain("original surface at y=" + seat + " in the crop");
          expect(text, label).toContain("Keep hair close");
          expect(text, label).toContain("Never add detail");
          expect(text, label).not.toMatch(
            /head close to|BODY AGE CONTRACT|AGE, BODY AND IDENTITY|SCALE REPAIR|not a template|taller than|visibly taller|scaled together|reference not a cap|source-person standing height|SUPPORT AND SCALE|originally centred|size, location, support/i,
          );
        }
        expect(whole).toBeTruthy();
        if (plan && whole) {
          expect(whole).toContain(
            `y=${crown + plan.shippingInProvider.top} and y=${support + plan.shippingInProvider.top}.`,
          );
          if (eligible) contexts++;
        }
        expect(localPatchJudgePrompt(h.id, { ageYears, render }, version)).toBe(
          localPatchJudgePrompt(h.id, { ageYears, render: storybookFor(version) }, version),
        );
        rows++;
      }
      expect(rows).toBe(54 * ages.length);
      expect(contexts).toBeGreaterThan(0);
    } finally {
      check.mockRestore();
    }
  },
  60_000,
);
