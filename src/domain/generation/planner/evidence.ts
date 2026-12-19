import { readSingleVisualReview, readSingleVisualReviewVersion, type SingleVisualReviewVersion } from '../single-visual-review';

type State = 'VALID' | 'HARD_FAIL' | 'INCONCLUSIVE' | 'INVALID' | 'NOT_EVALUATED';
export type Readings = { verdict: State; readSubject: State; readAnatomy: State };
type Wire = { status: 'UNOBSERVED' | 'REFUSAL' | 'INCOMPLETE' | 'TRANSPORT' } | { status: 'COMPLETE'; raw: string };
type Result = { code: string; outer: State; compatibility: boolean } & Readings;
const blank: Readings = { verdict: 'NOT_EVALUATED', readSubject: 'NOT_EVALUATED', readAnatomy: 'NOT_EVALUATED' };

// JSON.parse would discard the first occurrence. Never repair duplicate, potentially contradictory evidence.
export function duplicates(text: string) {
  const stack: Set<string>[] = [];
  // Scan tokens iteratively. A regex over multi-megabyte base64 values can
  // exhaust the regex stack. Only object keys need unescaping and comparison.
  let keys = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '{') {
      if (stack.length >= 128) return true;
      stack.push(new Set());
    } else if (ch === '}') stack.pop();
    else if (ch === '"') {
      const start = i++;
      while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
      if (i >= text.length) return true;
      let next = i+1;
      while (next < text.length && /\s/.test(text[next]!)) next++;
      if (text[next] !== ':' || !stack.length) continue;
      if (++keys > 4096 || i - start > 4096) return true;
      const key = JSON.parse(text.slice(start, i+1)) as string, current = stack.at(-1)!;
      if (current.has(key)) return true;
      current.add(key);
    }
  }
  return false;
}

/** A diagnostic read only. Does not grant publication even when all four readers agree. */
export function inspectReview(wire: Wire, version: SingleVisualReviewVersion, allowOfflineNote: boolean,
    inspect: (document: string) => Readings): Result {
  const none = (code: string, outer: State = 'INVALID'): Result => ({ ...blank, code, outer, compatibility: false });
  if (wire.status !== 'COMPLETE') return none(wire.status, 'NOT_EVALUATED');
  let raw = wire.raw, compatibility = false;
  try {
    if (duplicates(raw)) return none('DUPLICATE_FIELD');
    if (allowOfflineNote) {
      const data = JSON.parse(raw);
      if (data?.fixtureNote === 'offline-v1') {
        delete data.fixtureNote;
        raw = JSON.stringify(data);
        compatibility = true;
      }
    }
  } catch { return none('OUTER_INVALID'); }
  const value = readSingleVisualReview(raw);
  if (!value || readSingleVisualReviewVersion(raw) !== version) return none('OUTER_INVALID');
  const result = inspect(raw);
  const values = [result.verdict, result.readSubject, result.readAnatomy];
  const code = values.includes('HARD_FAIL') ? 'HARD_FAIL'
    : result.verdict === 'INVALID' ? 'VERDICT_INVALID'
    : result.readSubject === 'INVALID' ? 'SUBJECT_INVALID'
    : result.readAnatomy === 'INVALID' ? 'ANATOMY_INVALID'
    : value.doubt || values.some(v => v !== 'VALID') ? 'INCONCLUSIVE' : 'READABLE';
  return { code, outer: 'VALID', compatibility, ...result };
}
