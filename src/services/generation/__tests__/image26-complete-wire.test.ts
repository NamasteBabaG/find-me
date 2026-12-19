import { expect, it } from "vitest";
import sharp from "sharp";
import { SOURCE_PLACEMENT_RELEASE } from "../../../../content/adventures/source-placement-release";
import { detectivePlacementFamily } from "../../../../content/detectives/family-releases";
import { worldOfBoard } from "../../../../content/worlds";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import { SOURCE_NEIGHBOR_BUNDLE_VERSION, SOURCE_NEIGHBOR_GAMEPLAY_POLICY, SOURCE_NEIGHBOR_GAMEPLAY_READER,
  SOURCE_NEIGHBOR_POLICY, SOURCE_NEIGHBOR_READER } from "../../../domain/scene/local-patch-source-neighbors";
import { readSourceNeighborQualityBundle } from "../../../domain/generation/source-neighbor-quality-bundle";
import { structuredMediumPolicy } from "../../../domain/generation/visual-review-policy";
import { structuredMediumTarget, structuredMediumFault } from "../../../domain/generation/structured-medium-review";
import { TARGET_HEAD_VISIBLE_VERSION, targetHeadReturnDecision, targetHeadReturnPrompt, type TargetHeadEvidence } from "../../../domain/generation/target-head-return";
import { solBackgroundReviewBody } from "../../../infra/generation/openai-background-review";
import { sha256Bytes } from "../fixed-sprite";
import { syntheticImage26Wire } from "./image26-complete-wire";

const native = { width: 512, height: 768 };
const host = "https://synthetic.invalid/v1/";
const nativeBlank = () => sharp({ create: { ...native, channels: 3, background: "#264252" } }).png().toBuffer();
const blob = (data: Buffer) => new Blob([new Uint8Array(data)], { type: "image/png" });

it.each([["journey", 12], ["kingdom", 12], ["journey", 13], ["kingdom", 13]] as const)(
  "reads a masked synthetic marker through the %s v%i structured contract", async (world, version) => {
    const wire = syntheticImage26Wire(version);
    const compact = world === "kingdom" && version === 13;
    const release = version === 12 ? SOURCE_PLACEMENT_RELEASE : detectivePlacementFamily(world).manifest;
    const entry = release.inventory.find(x => worldOfBoard(x.boardId)?.slug === world &&
      (version !== 12 || world !== "journey" || x.hideId === "greatwall-v12-2"))!;
    const { effective: { child, returnRect, crop }, hideId, sourceNeighbors } = entry;
    const src = await nativeBlank();
    const mask = await sharp({ create: { ...native, channels: 4, background: "#000" } })
      .composite([{ input: { create: { width: child.width, height: child.height, channels: 4, background: "#fff" } },
        left: child.left, top: child.top, blend: "dest-out" }]).png().toBuffer();
    const form = new FormData();
    form.append("model", IMAGE26);
    form.append("quality", "high");
    form.append("size", "768x1152");
    form.append("image[]", blob(src));
    form.append("mask", blob(mask));
    form.append("prompt", "AUTHORITATIVE PLACEMENT DATA: " + JSON.stringify({ childEnvelope: child, returnWindow: returnRect, crop }) + ".");
    const reply = await wire.send(host + "images/edits", { method: "POST", body: form });
    const raw = await sharp(Buffer.from((await reply.json()).data[0].b64_json, "base64")).resize(512, 768, { fit: "fill" }).png().toBuffer();
    const candidateSha256 = sha256Bytes(raw);
    const proof: TargetHeadEvidence = { version: TARGET_HEAD_VISIBLE_VERSION, hideId, gameId: "synthetic", returned: returnRect, feather: 12,
      shippingSha256: candidateSha256, normalizedRawSha256: candidateSha256, geometrySha256: "a".repeat(64), identitySha256: "b".repeat(64),
      sourceRequestKey: "paint", sourceFingerprint: "c".repeat(64), sourcePayloadSha256: "d".repeat(64) };
    const neighbors = sourceNeighbors ? { contract: sourceNeighbors.contract,
      binding: { version: SOURCE_NEIGHBOR_BUNDLE_VERSION, contractSha256: sourceNeighbors.contractSha256, candidateSha256,
        ...(compact ? { policy: SOURCE_NEIGHBOR_GAMEPLAY_POLICY, reader: SOURCE_NEIGHBOR_GAMEPLAY_READER }
          : { policy: SOURCE_NEIGHBOR_POLICY, reader: SOURCE_NEIGHBOR_READER }) } } as const : undefined;
    const target = structuredMediumTarget(hideId, proof, false, neighbors);
    const prompt = ["Immutable candidate binding: " + JSON.stringify({ hideId, attempts: 1 }) + ". Evidence attempt: 1.",
      compact ? "SOURCE and SHIPPING 512x768 start at x=16,y=8 within BEFORE and AFTER." : "",
      ...(neighbors ? [(compact ? "SOURCE LOCATION AIDS: " : "AUTHORITATIVE SOURCE NEIGHBORS: ") + JSON.stringify({ contract: neighbors.contract }),
        (compact ? "" : "Separate answer. ") + "Wrapper binding metadata (do not add policy/reader fields to the answer): " +
          JSON.stringify(neighbors.binding) + "."] : []),
      targetHeadReturnPrompt(proof)].join("\n");
    const prefix = "EVIDENCE_ID=" + hideId + ":";
    const inputs = (after: Buffer) => solBackgroundReviewBody({ policy: structuredMediumPolicy("flex", false),
      effort: "medium", structured: target, prompt, images: [raw, after],
      labels: compact ? ["RAW: native provider 512x768", prefix + "after AFTER: native final SHIPPING context."]
        : [prefix + "native-provider-raw 512x768", prefix + "native-shipping-crown 512x768"] });
    const send = async (after: Buffer) => wire.send(host + "responses", { method: "POST", body: JSON.stringify(inputs(after)) });
    const ship = (image: Buffer) => compact
      ? sharp(image).extend({ left: 16, top: 8, right: 32, bottom: 16, background: "#455" }).png().toBuffer() : image;
    const response = await send(await ship(raw));
    const status = await wire.send(host + "responses/" + (await response.json()).id, { method: "GET" });
    const text = (await status.json()).output[0].content[0].text;
    expect(structuredMediumFault(text, target)).toBeNull();
    expect(targetHeadReturnDecision(text, proof).disposition).toBe("pass");
    if (neighbors) expect(readSourceNeighborQualityBundle(JSON.stringify(JSON.parse(text).assessment), neighbors))
      .toMatchObject({ ok: true, sourceNeighbors: { disposition: "pass" } });
    expect(wire.stats()).toEqual({ images: 1, portraits: 0, portraitChecks: 0, reviews: 1, errors: [] });
    await expect(send(await ship(src))).rejects.toThrow("missing from SHIPPING");
    expect(wire.stats().reviews).toBe(1);
  });
