/** Service decisions over transactionally re-read facts. No delivery side effects here. */
export type Delivery = Readonly<{
  now:number; authorized:boolean; verified:boolean; refunded:boolean; refundUnknown:boolean;
  ownerEpoch:number; expectedEpoch:number; manifest:string; expectedManifest:string;
  recipient:string; expectedRecipient:string; currentPayload:string; storedPayload:string;
  frozenKey:string; lastKey:string; firstSent:number|null; accepted:boolean; received:boolean;
  eligibleLink:boolean; reachable:boolean; approved:number; uniquePositions:number;
}>;
export function deliveryDecision(s: Delivery) {
  if (s.authorized!==true || s.verified!==true || s.refunded!==false ||
      !Number.isSafeInteger(s.ownerEpoch) || s.ownerEpoch<1 || s.ownerEpoch!==s.expectedEpoch) return 'STOP';
  if (s.refundUnknown!==false) return 'RECONCILE_PAYMENT';
  if (!s.manifest || s.manifest!==s.expectedManifest || s.approved!==27 || s.uniquePositions!==27 ||
      s.reachable!==true || s.eligibleLink!==true) return 'RECOVER_ASSETS';
  if (!s.recipient || s.recipient!==s.expectedRecipient || !s.currentPayload ||
      s.currentPayload!==s.storedPayload || !s.frozenKey || s.lastKey!==s.frozenKey) return 'REAUTHORIZE';
  if (s.received===true) return 'SERVER_RECEIVED';
  if (s.accepted===true) return 'TRACK';
  if (!Number.isSafeInteger(s.now) || s.now<0 || s.accepted!==false || s.received!==false) return 'FAULT';
  if (s.firstSent===null) return 'SEND';
  if (!Number.isSafeInteger(s.firstSent) || s.firstSent<0 || s.firstSent>s.now) return 'FAULT';
  return s.now-s.firstSent<86400 ? 'RETRY_SAME_KEY' : 'RECONCILE_DELIVERY';
}
/** Pre-payment transactions remain separated from the per-world cap. Unknown reservations
 * already count in reserved. Never subtract the same pending request twice at midnight. */
type Ledger = { settled:number; reserved:number; unknownIncluded:number };
export function costView(production: Ledger, prepayment: Ledger, carried: number, dailyLimit: number) {
  const ok=(v:number)=>Number.isSafeInteger(v) && v>=0;
  for (const r of [production,prepayment]) if (!ok(r.settled)||!ok(r.reserved)||!ok(r.unknownIncluded)||
      r.unknownIncluded>r.reserved) return null;
  if (!ok(carried)||!ok(dailyLimit)) return null;
  const world=production.settled+production.reserved, before=prepayment.settled+prepayment.reserved;
  // carried contains only still-open obligations from OTHER days absent from both ledgers.
  const daily=world+before+carried;
  return ok(daily) ? { world,before,daily,available:Math.max(0,dailyLimit-daily) } : null;
}
