export type Use = Readonly<{
  environment:string; project:string; credentialProject:string; endpoint:string; model:string;
  background:boolean; store:boolean; files:boolean; tools:boolean; data:'synthetic'|'minor';
}>;
export type Grant = Omit<Use,'credentialProject'> & Readonly<{
  validFrom:number; validUntil:number; ownerApproval:string; version:string; zdr:boolean; retirement:number|null;
}>;
const fields = ['environment','project','endpoint','model','background','store','files','tools','data'] as const;
/** Eligibility only. No projects, API keys or account claims in this file. */
export function providerEligibility(use:Use, grants:readonly Grant[], now:number) {
  if (!Number.isSafeInteger(now) || now<0 || !use.environment || !use.project || !use.model || !use.endpoint ||
      use.project!==use.credentialProject || use.store!==false || use.files!==false || use.tools!==false ||
      !['minor','synthetic'].includes(use.data) || typeof use.background!=='boolean') return 'BLOCK';
  const matches = grants.filter(row=>fields.every(k=>row[k]===use[k]));
  if (matches.length!==1) return 'BLOCK';
  const grant=matches[0]!;
  if (!grant.version || !grant.ownerApproval || !Number.isSafeInteger(grant.validFrom) ||
      !Number.isSafeInteger(grant.validUntil) || grant.validFrom<0 || grant.validFrom>now || grant.validUntil<=now ||
      (grant.retirement!==null && (!Number.isSafeInteger(grant.retirement) || now>=grant.retirement))) return 'BLOCK';
  if (use.data==='minor' && (grant.zdr!==true || use.background)) return 'BLOCK';
  return 'RECHECK_BEFORE_SEND';
}
