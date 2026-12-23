import assert from "node:assert/strict";
import type { GameConfig } from "../../../domain/game/config";
import type { SpareRelease } from "../../../domain/scene/spare-placement";
import { fillTemplate } from "../../../lib/copy";
import { sceneBySlug } from "../../scene-catalog.service";
import type { FinalArtShot } from "../player-art-final-receipt";

export function assertRestoredPlacement(config: GameConfig, release: SpareRelease, picture: FinalArtShot, locale: "he" | "en") {
  const { profile } = release;
  assert(profile.version === "spare-placement/v2");
  const original = sceneBySlug(profile.boardId, profile.sceneVersion)
    ?.targets.find(target => target.id === profile.targetId)?.slots[0];
  const published = config.scenes.find(scene => scene.slug === profile.boardId)?.targets.find(target => target.id === profile.targetId);
  assert(original && published);
  assert(published.sprite.kind === "image");
  assert.deepEqual(published.sprite.rect, JSON.parse(picture.rectJson));
  assert.deepEqual(published.sprite.hitRect, JSON.parse(picture.hitRectJson));
  assert.deepEqual(published.sprite.anchor, JSON.parse(picture.headAnchorJson));
  const hint = published.slots[0];
  assert(hint);
  assert.deepEqual(hint.hintZone, original.hintZone);
  assert.equal(hint.hintText, fillTemplate(original.hintText[locale], { name: config.child.name }));
}
