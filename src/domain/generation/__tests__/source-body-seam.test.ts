import { describe, expect, it } from 'vitest';
import { JOURNEY_WINDOW_BODY_MANIFEST } from '../../../../content/detectives/journey-window-release-v1';
import { sourceBodyEditable } from '../../scene/source-body-repair';
import { bodySeamSelectionIndex, composeBodySeam, seamAuthority, seamRefusal } from '../source-body-seam';
import { sourceBodyGapCandidate } from '../source-body-gap';

describe('source seam selection uses real paid attempt numbers', () => {
  const missing = { attempt: 1 as const, authorizationSha256: 'b'.repeat(64) };
  const pair = [{ attempt: 2, cost: 40 }, { attempt: 3, cost: 20 }];
  const trio = [{ attempt: 1, cost: 50 }, ...pair];
  it('chooses either of the retained attempts without indexing a nonexistent final', () => {
    for (const [cost, winner] of [[0, 2], [20, 2], [30, 3]] as const) {
      const shots = [{ attempt: 2, cost }, pair[1]!];
      expect(shots[bodySeamSelectionIndex(shots, null, missing)]?.attempt).toBe(winner);
    }
  });
  it('preserves a complete comparison and its deterministic fallback', () => {
    for (const choice of [1, 2, 3]) expect(trio[bodySeamSelectionIndex(trio, choice)]?.attempt).toBe(choice);
    expect(trio[bodySeamSelectionIndex(trio, null)]?.attempt).toBe(3);
  });
  it('rejects missing authorization, duplicates, unsafe scores and a judge for a different set', () => {
    expect(() => bodySeamSelectionIndex(pair, null)).toThrow();
    expect(() => bodySeamSelectionIndex(pair, 2, missing)).toThrow();
    expect(() => bodySeamSelectionIndex(trio, null, missing)).toThrow();
    expect(() => bodySeamSelectionIndex(trio, 4)).toThrow();
    expect(() => bodySeamSelectionIndex(pair, null, { ...missing, authorizationSha256: '' })).toThrow();
    for (const shots of [[], [pair[0]!], [...pair].reverse(), [pair[0]!, pair[0]!], [pair[0]!, { attempt: 3, cost: NaN }]])
      expect(() => bodySeamSelectionIndex(shots, null, missing)).toThrow();
  });
});

describe.each(JOURNEY_WINDOW_BODY_MANIFEST.entries)('paid edge repair $hideId', g => {
  it('copies only a lower-error seam in the measured margin and preserves all protected pixels', () => {
    const source = new Uint8Array(512*768*4).fill(255);
    const raw = new Uint8Array(source);
    const authority = seamAuthority(g)!;
    for (const {side,edge,from,to} of authority.strips) {
      for (let p=from; p<=to;p++) for (let d=0;d<5;d++) {
        const axis=edge+(side === 'left' || side === 'top' ? -d : d);
        const pixel=(side === 'left' || side === 'right' ? p*512+axis : axis*512+p)*4;
        raw.fill(50+d*41,pixel,pixel+3);
        if (!d) source.set(raw.subarray(pixel,pixel+4),pixel);
      }
    }
    const {pixels,proof} = composeBodySeam(g,raw,source);
    expect(proof.changedPixels).toBeGreaterThan(48);
    expect(proof.improvement).toBeGreaterThan(1024);
    expect(Buffer.compare(Buffer.from(pixels),Buffer.from(composeBodySeam(g,raw,source).pixels))).toBe(0);
    let differences=0;
    for(let i=0;i<pixels.length;i+=4){
      if (pixels[i]===source[i]) continue;
      const x=i/4%512, y=Math.floor(i/2048), r=g.returnRect;
      if(x<=r.left || y<=r.top || x>=r.left+r.width-1 || y>=r.top+r.height-1 ||
        sourceBodyEditable(g,x,y) || g.protectedRects.some(b=>x>=b.left&&y>=b.top&&x<b.left+b.width&&y<b.top+b.height)
        || pixels[i]!==raw[i]) throw Error('unlicensed pixel');
      differences++;
    }
    expect(differences).toEqual(proof.changedPixels);
    expect(composeBodySeam(g,source,source).proof.changedPixels).toBe(0);
    expect(seamAuthority({...g,sourceSha256:'a'.repeat(64)})).toBeNull();
  });
  it('requires the specific paid defect and never recycles a corrected answer', () => {
    const verdict = {verdict:'fail',severeSeam:'fail',childComplete:'fail',childOnlyOnce:'pass',
      faceLikeness:'pass',faceReadable:'pass',ageAppropriate:'pass',scaleRight:'pass',styleMatch:'pass',
      faults:[{check:'severeSeam'},{check:'childComplete'}]};
    const j={verdict,hide:g.hideId,wireFault:null,reviewState:'board-review-complete',qualityDisposition:{state:'retry'},
      boardReview:{dual:{single:'single-sol-medium/v1'}},sourceBodyBirth:{rowId:'variant',attempt:3,hideId:g.hideId}};
    const row={status:'FAILED',id:'variant',assetId:'synthetic',attempts:3,judgeJson:JSON.stringify(j)};
    expect(sourceBodyGapCandidate(row)).toBe(true);
    expect(sourceBodyGapCandidate({...row,judgeJson:JSON.stringify({...j,sourceBodyGapFill:{}})})).toBe(false);
    expect(sourceBodyGapCandidate({...row,attempts:2})).toBe(false);
    expect(seamRefusal({...verdict,faceLikeness:'fail'})).toBe(false);
    expect(seamRefusal({...verdict,faults:[...verdict.faults,{check:'ageAppropriate'}]})).toBe(false);
  });
});
