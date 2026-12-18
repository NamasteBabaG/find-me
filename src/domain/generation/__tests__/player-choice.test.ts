import { describe, expect, it } from 'vitest';
import {playerChoice,playerChoiceFits,PLAYER_CHOICE_PROMPT} from '../player-choice';
import {seamRefusal} from '../source-body-seam';
import {sourceBodyGapReviewDirection} from '../source-body-gap';
import {BODY_SEAM_VERSION} from '../source-body-seam';

describe('whole illustration, final player choice',()=>{
  it('accepts exactly one of the three and ignores no conflicting fields',()=>{
    for(const choice of [1,2,3])expect(playerChoice(JSON.stringify({choice}))).toBe(choice);
    for(const raw of ['{"choice":4}','{"choice":2,"choice":3}','{"choice":1,"pass":true}',null,'{}'])
      expect(playerChoice(raw)).toBeNull();
  });
  it('leaves capacity for every final review, never enlarges the cap',()=>{
    expect(playerChoiceFits(6000000,580000,2,250000,80000)).toBe(true);
    expect(playerChoiceFits(6000000,579999,2,250000,80000)).toBe(false);
    expect(playerChoiceFits(6000000,2000000,2,250000,80001)).toBe(false);
    expect(playerChoiceFits(4000000,2000000,2,250000,80000)).toBe(false);
    expect(playerChoiceFits(6000000,2000000,0,250000,80000)).toBe(false);
  });
  it('uses the play view across the whole character and does not target any one detail',()=>{
    expect(PLAYER_CHOICE_PROMPT).toContain('whole illustration');
    expect(sourceBodyGapReviewDirection(BODY_SEAM_VERSION)).toContain('including around the head');
    expect(PLAYER_CHOICE_PROMPT).not.toMatch(/hand|shoe|hair|crown|foot|sand|paving/i);
    const v={verdict:'fail',childComplete:'pass',severeSeam:'pass',pictureWhole:'fail',childOnlyOnce:'pass',
      faceLikeness:'pass',faceReadable:'pass',ageAppropriate:'pass',scaleRight:'pass',styleMatch:'pass',faults:[{check:'pictureWhole'}]};
    expect(seamRefusal(v)).toBe(true);
    expect(seamRefusal({...v,faceReadable:'fail'})).toBe(false);
  });
});
