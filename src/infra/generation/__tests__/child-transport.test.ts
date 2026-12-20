import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { approvedTrialTransport, privateProviderFetch, trialDiagnosisFetch } from '../child-transport';
import { judgePrompt } from '../judge';
import { boardJudgePrompt } from '../board-verdict';

const { settings } = vi.hoisted(() => ({ settings: {} as Record<string, string> }));
vi.mock('../../../lib/env', () => ({ env: () => settings }));
it.each([['world', 'newyork'], ['map', 'journey']])('rejects retired model overrides in the %s authoring tool before reading a key', (tool, slug) => {
  const run = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/generate-' + tool + '.ts',
    slug, '--model=gpt-image-2', '--dry'], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
  expect(run.status).toBe(1);
  expect(run.stderr).toContain('Authoring requires gpt-image-2.6-sunburst');
}, 20_000);

const source = Buffer.from('synthetic-input');
const grant = {
  APP_ENV: 'qa', PAYMENT_PROVIDER: 'mock', GENERATION_PROVIDER: 'openai', GENERATION_ENABLED: 'on',
  GENERATION_MODEL: 'gpt-image-2.6-sunburst', LOCAL_PATCH_IDENTITY_SOURCE: 'face-crop-v1',
  QA_IMAGE26_TRIAL: 'synthetictrial001',
  QA_IMAGE26_SYNTHETIC_SHA256: createHash('sha256').update(source).digest('hex'),
};
const post = (body: object) => ({ method: 'POST', body: JSON.stringify(body) });
const responses = 'https://api.openai.com/v1/responses';
const chat = 'https://api.openai.com/v1/chat/completions';
const identity = { store: false, model: 'gpt-6.1-sol', reasoning_effort: 'high' };
const diagnosis = { store: false, model: 'gpt-5.6-sol', reasoning_effort: 'medium', service_tier: 'default',
  max_completion_tokens: 4000, response_format: { type: 'json_object' } };
const background = { store: false, model: identity.model, background: true,
  text: { format: { type: 'json_schema', strict: true } } };

afterEach(() => { vi.unstubAllGlobals(); });
describe('child provider admission', () => {
  it('removes the display label even when an older caller supplies it', () => {
    for (const prompt of [judgePrompt, boardJudgePrompt]) {
      expect(prompt('PRIVATE_SENTINEL')).toBe(prompt());
      expect(prompt('PRIVATE_SENTINEL')).not.toContain('PRIVATE_SENTINEL');
    }
  });
  it.each([
    { APP_ENV: 'production' }, { GENERATION_ENABLED: 'off' }, { PAYMENT_PROVIDER: 'live' },
    { LOCAL_PATCH_IDENTITY_SOURCE: 'full-source-v1' }, { GENERATION_MODEL: 'gpt-image-2' },
    { QA_IMAGE26_TRIAL: '' }, { QA_IMAGE26_SYNTHETIC_SHA256: '' },
  ])('refuses a changed authority %o before any POST', async difference => {
    const wire = vi.fn(async () => new Response());
    vi.stubGlobal('fetch', wire);
    Object.assign(settings, grant, difference);
    expect(approvedTrialTransport(source)).toBe(false);
    await expect(privateProviderFetch(chat, post(identity))).rejects.toThrow('CHILD_PROVIDER_AUTHORITY_REQUIRED');
    await expect(trialDiagnosisFetch(chat, post(diagnosis))).rejects.toThrow('CHILD_PROVIDER_AUTHORITY_REQUIRED');
    await expect(privateProviderFetch(responses, post(background))).rejects.toThrow('CHILD_PROVIDER_AUTHORITY_REQUIRED');
    expect(wire).not.toHaveBeenCalled();
    await privateProviderFetch(responses + '/synthetic', { method: 'GET' });
    await privateProviderFetch(responses + '/synthetic/cancel', { method: 'POST' });
    expect(wire).toHaveBeenCalledTimes(2);
  });
  it('requires the scoped source, model, role, endpoint and storage policy', async () => {
    Object.assign(settings, grant);
    const wire = vi.fn(async () => new Response());
    vi.stubGlobal('fetch', wire);
    expect(approvedTrialTransport(source)).toBe(true);
    expect(approvedTrialTransport(Buffer.from('different'))).toBe(false);
    await expect(privateProviderFetch(chat, post(diagnosis))).rejects.toThrow();
    await expect(trialDiagnosisFetch(chat, post(identity))).rejects.toThrow();
    await expect(trialDiagnosisFetch(chat, post({ ...diagnosis, store: true }))).rejects.toThrow();
    await expect(trialDiagnosisFetch(chat, post({ ...diagnosis, max_completion_tokens: 4001 }))).rejects.toThrow();
    for (const [url, body] of [
      [chat, { ...identity, store: true }], [chat, { ...identity, reasoning_effort: 'low' }],
      [chat, { ...identity, model: 'other' }], [responses, { ...background, background: false }],
      [responses, { ...background, text: {} }], ['https://api.anthropic.com/v1/messages/batches', identity],
    ] as const) await expect(privateProviderFetch(url, post(body))).rejects.toThrow('CHILD_PROVIDER_AUTHORITY_REQUIRED');
    await expect(privateProviderFetch(chat, { ...post(identity), method: 'post' })).rejects.toThrow();
    await expect(privateProviderFetch(new Request(chat, post(identity)))).rejects.toThrow();
    expect(wire).not.toHaveBeenCalled();
    await privateProviderFetch(chat, post(identity));
    await privateProviderFetch(responses, post(background));
    await trialDiagnosisFetch(chat, post(diagnosis));
    expect(wire).toHaveBeenCalledTimes(3);
  });
});
