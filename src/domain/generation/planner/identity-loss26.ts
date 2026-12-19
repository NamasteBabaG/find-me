import { IDENTITY26 } from './image26';

/** A response with usage and zero results cannot itself pay for another request.
 * Match a separate reconciliation decision. The issuer must repeat these checks
 * atomically against the current ledger and protected remainder when reserving. */
export type InitialLoss = Readonly<{
  world: string; epoch: number; operation: string; receipt: string; billed: number; payload: string;
}>;
export type InvestigatedLoss = InitialLoss & Readonly<{
  decision: 'confirmed-unrecoverable' | 'unknown' | 'refused' | 'recovered';
  permit: string; expires: number; settled: number; reserved: number; protected: number; ceiling: number;
  maximum: number; replaceOnce: boolean;
}>;
export function loss26Decision(a: InitialLoss, r: InvestigatedLoss | null, now: number) {
  if (!r || r.decision !== 'confirmed-unrecoverable' || r.replaceOnce !== true ||
      !r.permit || !/^[A-Za-z0-9_-]{1,80}$/.test(r.permit) || r.expires <= now) return 'STOP';
  if (a.world !== r.world || a.epoch !== r.epoch || a.operation !== r.operation || a.receipt !== r.receipt ||
      a.billed !== r.billed || a.payload !== r.payload || !/^[a-f0-9]{64}$/.test(a.operation) ||
      !/^[a-f0-9]{64}$/.test(a.payload) || !/^req[-_][A-Za-z0-9_-]{1,160}$/.test(a.receipt) ||
      ![now,r.expires,a.epoch,a.billed,r.settled,r.reserved,r.protected,r.maximum,r.ceiling]
        .every(n=>Number.isSafeInteger(n) && n>=0) || !a.epoch || !a.billed || r.settled<a.billed ||
      a.billed>IDENTITY26.holdMicroUsd || r.ceiling>6_000_000 || !r.ceiling || !r.maximum ||
      r.maximum>IDENTITY26.holdMicroUsd) return 'FAULT';
  if (r.settled+r.reserved+r.protected+IDENTITY26.holdMicroUsd>r.ceiling) return 'UNFUNDED';
  return 'RESERVE_ONCE';
}
