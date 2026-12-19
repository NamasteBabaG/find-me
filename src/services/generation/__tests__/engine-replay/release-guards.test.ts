import { describe, expect, it } from 'vitest';
import { finding, disposition, currentReview, reviewFormat, type ReviewBinding } from '@/domain/generation/planner/review26';
import { costView, deliveryDecision, type Delivery } from '@/domain/generation/planner/delivery';

const good = { identity:'ok', age:'ok', face:'ok', anatomy:'ok', style:'ok', difficulty:'ok', hitArea:'ok',
  composition:'ok', seam:'none', play:'clear', zoom:'clear', reason:'' };
const inspect = (v: unknown) => finding({state:'COMPLETE',raw:JSON.stringify(v)});
const delivery: Delivery = {
  now:90001, verified:true, authorized:true, refunded:false, refundUnknown:false, ownerEpoch:3, expectedEpoch:3,
  manifest:'m', expectedManifest:'m', recipient:'r', expectedRecipient:'r', currentPayload:'body', storedPayload:'body',
  lastKey:'one', frozenKey:'one', firstSent:null, accepted:false, received:false, eligibleLink:true, reachable:true, approved:27,
  uniquePositions:27,
};
const binding: ReviewBinding = { order:'order-a', world:'world-13',asset:'patch',pixels:'pixels', identity:'person',
  geometry:'window',click:'hit',policy:'version', ownerEpoch:1, authorizationEpoch:2, assetEpoch:1 };
describe('strict visual facts and approval boundary',()=>{
  it('requires every key exactly once and rejects partial answers',()=>{
    expect(reviewFormat.strict).toBe(true);
    expect(reviewFormat.schema.additionalProperties).toBe(false);
    expect(Object.keys(good).sort()).toEqual([...reviewFormat.schema.required].sort());
    expect(inspect(good)).toBe('PASS');
    for (const field of reviewFormat.schema.required) expect(inspect({...good,[field]:undefined})).toBe('NO_VERDICT');
    expect(inspect({...good,unrecognized:true})).toBe('NO_VERDICT');
    expect(finding({state:'COMPLETE',raw:'{"face":"fail",'+JSON.stringify(good).slice(1)})).toBe('NO_VERDICT');
    expect(finding({state:'INCOMPLETE'})).toBe('NO_VERDICT');
    expect(finding({state:'REFUSAL'})).toBe('SAFETY_REFUSAL');
    expect(finding({state:'TRANSPORT'})).toBe('INFRA_ERROR');
  });
  it('protects all non-cosmetic requirements and both scale views',()=>{
    for (const key of ['age','face','anatomy','style','difficulty','hitArea','composition']) {
      expect(inspect({...good,[key]:'fail'})).toBe('HARD_FAIL');
    }
    const minor={...good,seam:'cosmetic',reason:'technical view only'};
    expect(inspect(minor)).toBe('MINOR');
    expect(disposition([inspect(minor)],true,false)).toBe('ELIGIBLE');
    expect(disposition([inspect(minor)],false,false)).toBe('ALTERNATIVE');
    expect(inspect({...minor,zoom:'visible'})).toBe('HARD_FAIL');
    expect(inspect({...minor,play:'visible'})).toBe('HARD_FAIL');
    expect(inspect({...minor,zoom:'unknown'})).toBe('INCONCLUSIVE');
    expect(inspect({...minor,seam:'material'})).toBe('HARD_FAIL');
  });
  it('never votes away a disqualifier, missing observation or safety refusal',()=>{
    expect(disposition([inspect({...good,identity:'fail'}),'PASS'],true,true)).toBe('REJECT');
    expect(disposition(['HARD_FAIL','PASS','PASS'],true,true)).toBe('REJECT');
    expect(disposition(['SAFETY_REFUSAL','PASS'],true,true)).toBe('BLOCK');
    expect(disposition(['UNOBSERVED','PASS'],true,true)).toBe('FAULT');
    expect(disposition(['INFRA_ERROR'],true,false)).toBe('RECONCILE');
  });
  it('does not invent a reason, permits one adjudication only for an unresolved input',()=>{
    expect(inspect({...good,identity:'unknown'})).toBe('NO_VERDICT');
    expect(disposition(['NO_VERDICT'],true,false)).toBe('DECODE_BEFORE_REVIEW');
    expect(disposition(['NO_VERDICT','PASS'],true,true)).toBe('ELIGIBLE');
    expect(disposition(['NO_VERDICT','PASS'],true,false)).toBe('FAULT');
    expect(disposition(['INCONCLUSIVE','NO_VERDICT'],true,true)).toBe('ALTERNATIVE');
    expect(disposition(['NO_VERDICT','INCONCLUSIVE','PASS'],true,true)).toBe('FAULT');
  });
  it('invalidates a prepared approval when any bound dependency changes',()=>{
    expect(currentReview(binding,binding)).toBe(true);
    for (const k of Object.keys(binding)) expect(currentReview(binding,{...binding,[k]:'changed'})).toBe(false);
    expect(currentReview(binding,{...binding,authorizationEpoch:3})).toBe(false);
  });
});
describe('pre-send and accounting gates',()=>{
  it.each([
    [{},'SEND'],[{recipient:'new'},'REAUTHORIZE'],[{currentPayload:'different'},'REAUTHORIZE'],
    [{lastKey:'new'},'REAUTHORIZE'],[{eligibleLink:false},'RECOVER_ASSETS'],[{reachable:false},'RECOVER_ASSETS'],
    [{approved:26},'RECOVER_ASSETS'],[{uniquePositions:26},'RECOVER_ASSETS'],[{verified:false},'STOP'],
    [{authorized:false},'STOP'],[{refunded:true},'STOP'],[{ownerEpoch:4},'STOP'],
    [{refundUnknown:true},'RECONCILE_PAYMENT'],[{accepted:true},'TRACK'],[{received:true},'SERVER_RECEIVED'],
    [{firstSent:3602},'RETRY_SAME_KEY'],[{firstSent:3601},'RECONCILE_DELIVERY'],[{firstSent:0},'RECONCILE_DELIVERY'],
    [{firstSent:99999},'FAULT'],
  ] as const)('delivery with %j => %s',(patch,outcome)=>{
    expect(deliveryDecision({...delivery,...patch})).toBe(outcome);
  });
  it('shows the pre-payment cost separately and carries prior unknown exposure only once',()=>{
    const orders={settled:3331420,reserved:150000,unknownIncluded:150000};
    const screening={settled:830,reserved:90,unknownIncluded:90};
    expect(costView(orders,screening,121000,4000000)).toEqual({world:3481420,before:920,daily:3603340,available:396660});
    expect(costView(orders,{...screening,unknownIncluded:91},0,4000000)).toBeNull();
    expect(costView(orders,screening,121000,3000000)?.available).toBe(0);
  });
});
