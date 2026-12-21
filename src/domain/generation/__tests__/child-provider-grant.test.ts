import { describe, expect, it } from 'vitest';
import { CHILD_PROVIDER_GRANT, PRODUCTION_PARITY_ROUTES, grantActive, grantApproved, grantedRoute,
  type ChildProviderGrant } from '../child-provider-grant';

const approved: ChildProviderGrant = { ...CHILD_PROVIDER_GRANT, approvedBy: 'test owner', approvedAt: '2026-01-01', decision: 'test only' };
const prod = { appEnv: 'production', grantVersion: CHILD_PROVIDER_GRANT.version };

describe('the shipped real-child provider grant', () => {
  it('is not approved, so no route is open whatever the deployment says', () => {
    expect(CHILD_PROVIDER_GRANT.approvedAt).toBeNull();
    expect(CHILD_PROVIDER_GRANT.approvedBy).toBeNull();
    expect(CHILD_PROVIDER_GRANT.decision).toBeNull();
    expect(grantApproved(CHILD_PROVIDER_GRANT)).toBe(false);
    expect(grantActive(CHILD_PROVIDER_GRANT, prod)).toBe(false);
  });

  it('lists only the production-parity routes, frozen', () => {
    expect(CHILD_PROVIDER_GRANT.version).toBe('prod-parity-77e5c20c/v1');
    expect(PRODUCTION_PARITY_ROUTES.map(r => `${r.endpoint} ${r.model}`)).toEqual([
      'https://api.openai.com/v1/images/edits gpt-image-2.6-sunburst',
      'https://api.openai.com/v1/chat/completions gpt-6.1-sol',
      'https://api.openai.com/v1/responses gpt-6.1-sol',
      'https://api.openai.com/v1/chat/completions gpt-5.6-sol',
      'https://api.openai.com/v1/moderations omni-moderation-latest',
      'https://api.openai.com/v1/chat/completions gpt-5.4-mini-2026-03-17',
    ]);
    expect(Object.isFrozen(PRODUCTION_PARITY_ROUTES) && PRODUCTION_PARITY_ROUTES.every(Object.isFrozen)).toBe(true);
    expect(Object.isFrozen(CHILD_PROVIDER_GRANT)).toBe(true);
    // No Anthropic route, no other host, and every JSON route but moderation pins store:false.
    for (const r of PRODUCTION_PARITY_ROUTES) {
      expect(r.endpoint.startsWith('https://api.openai.com/v1/')).toBe(true);
      if (r.body === 'json' && !r.endpoint.endsWith('/moderations')) expect(r.required.store).toBe(false);
    }
    expect(PRODUCTION_PARITY_ROUTES.find(r => r.endpoint.endsWith('/responses'))?.required.background).toBe(true);
  });
});

describe('grant activation', () => {
  it('needs an approved record, production and the exact version together', () => {
    expect(grantActive(approved, prod)).toBe(true);
    expect(grantActive(approved, { ...prod, appEnv: 'qa' })).toBe(false);
    expect(grantActive(approved, { ...prod, grantVersion: undefined })).toBe(false);
    expect(grantActive(approved, { ...prod, grantVersion: 'prod-parity-77e5c20c/v0' })).toBe(false);
    expect(grantActive(CHILD_PROVIDER_GRANT, prod)).toBe(false);
    expect(grantActive({ ...approved, version: 'BAD VERSION' }, { ...prod, grantVersion: 'BAD VERSION' })).toBe(false);
  });

  it('never throws on a hostile body and refuses it', () => {
    const url = 'https://api.openai.com/v1/chat/completions';
    for (const body of [null, 1, 'x', [], { model: 'gpt-6.1-sol', store: false, ['__proto__']: { store: false } }])
      expect(grantedRoute(approved, prod, { url, method: 'POST', kind: 'json', body })).toBeNull();
    expect(grantedRoute(approved, prod, { url, method: 'GET', kind: 'json', body: {} })).toBeNull();
  });
});
