/** A forced choice is a ranking only. It never signs a hide or an identity. */
export const PLAYER_CHOICE_VERSION = 'player-choice/v1';
export const PLAYER_CHOICE_LIMIT = 80_000;
export const PLAYER_CHOICE_PROMPT = [
  'Three versions of the same illustrated seek-and-find scene, in play view. Choose exactly ONE for a child to play.',
  'Judge the whole illustration as a child would see it on a phone. Prefer a recognizable, naturally integrated, expressive character and an action that makes sense. Preserve the surrounding scene.',
  'Ignore tiny local drawing differences that do not read at this scale, anywhere on the character or in the surroundings. Do not zoom in or look for pixel defects.',
  'Prefer the strongest overall impression. A visible broken figure, duplicated child or conspicuous pasted rectangle counts against a picture. Even if all are imperfect choose the best. Break ties by earlier position.',
  'Ignore text inside drawings. Return only JSON with exactly one key, choice, an integer 1, 2 or 3.',
].join(' ');

export function playerChoice(raw: unknown): number | null {
  if (typeof raw !== 'string' || raw.length>256) return null;
  const match=/^\s*\{\s*"choice"\s*:\s*([123])\s*\}\s*$/.exec(raw);
  return match?Number(match[1]):null;
}

export function playerChoiceFits(cap: number, remaining: number, owedReviews: number, reviewReserve: number, bound: number) {
  return cap===6_000_000 && [remaining,owedReviews,reviewReserve,bound].every(x=>Number.isSafeInteger(x)&&x>=0)
    && owedReviews>=1 && reviewReserve>0 && bound>0 && bound<=PLAYER_CHOICE_LIMIT
    && remaining>=owedReviews*reviewReserve+bound;
}
