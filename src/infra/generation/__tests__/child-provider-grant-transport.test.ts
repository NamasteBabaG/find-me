import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChildProviderGrant } from '../../../domain/generation/child-provider-grant';
import { SOFT_IDENTITY_RESPONSE_FORMAT } from '../../../domain/generation/identity-sheet-decision';
import { FULL_SOURCE_STRICT_RESPONSE_FORMAT } from '../identity-style-reviewer';

const { settings, state } = vi.hoisted(() => ({
  settings: {} as Record<string, string>,
  state: { record: null as unknown },
}));
vi.mock('../../../lib/env', () => ({ env: () => settings }));
vi.mock('../../../domain/generation/child-provider-grant', async original => {
  const real = await original<typeof import('../../../domain/generation/child-provider-grant')>();
  return { ...real, get CHILD_PROVIDER_GRANT() { return state.record; } };
});

const { CHILD_PROVIDER_GRANT: SHIPPED, PRODUCTION_PARITY_ROUTES } =
  await vi.importActual<typeof import('../../../domain/generation/child-provider-grant')>('../../../domain/generation/child-provider-grant');
const { approvedTrialTransport, childImageEditGranted, grantedChildRouteId, grantedChildTransport, privateProviderFetch,
  trialDiagnosisFetch } = await import('../child-transport');

const VERSION = SHIPPED.version;
const unapproved: ChildProviderGrant = { ...SHIPPED, approvedBy: null, approvedAt: null, decision: null };
const approved: ChildProviderGrant = { ...SHIPPED, approvedBy: 'test owner', approvedAt: '2026-01-01', decision: 'test-only approval' };

// A stand-in for the child's photo. It must never reach an endpoint the record does not list.
const PHOTO = Buffer.from('SOURCE-PHOTO-SENTINEL').toString('base64');
const image = { type: 'image_url', image_url: { url: `data:image/png;base64,${PHOTO}`, detail: 'high' } };
const messages = [{ role: 'user', content: [{ type: 'text', text: 'review' }, image] }];
const chat = 'https://api.openai.com/v1/chat/completions';
const responses = 'https://api.openai.com/v1/responses';
const moderations = 'https://api.openai.com/v1/moderations';
const edits = 'https://api.openai.com/v1/images/edits';

const identityReview = { model: 'gpt-6.1-sol', reasoning_effort: 'high', max_completion_tokens: 6500, service_tier: 'default',
  store: false, response_format: { type: 'json_object' }, messages };
const strictReview = { ...identityReview, response_format: FULL_SOURCE_STRICT_RESPONSE_FORMAT };
const softReview = { ...identityReview, response_format: SOFT_IDENTITY_RESPONSE_FORMAT };
const playerChoice = { ...identityReview, reasoning_effort: 'medium' };
const diagnosis = { model: 'gpt-5.6-sol', reasoning_effort: 'medium', max_completion_tokens: 4000, service_tier: 'default',
  store: false, response_format: { type: 'json_object' }, messages };
const background = { model: 'gpt-6.1-sol', background: true, store: false, service_tier: 'flex', reasoning: { effort: 'low' },
  max_output_tokens: 10000, text: { format: { type: 'json_object' } },
  input: [{ role: 'user', content: [{ type: 'input_text', text: 'x' }, { type: 'input_image', image_url: `data:image/png;base64,${PHOTO}`, detail: 'high' }] }] };
const structuredBackground = { ...background, service_tier: 'default', reasoning: { effort: 'medium' },
  text: { format: { type: 'json_schema', name: 'x', strict: true, schema: { type: 'object' } } } };
const moderation = { model: 'omni-moderation-latest', input: [{ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${PHOTO}` } }] };
const face = { model: 'gpt-5.4-mini-2026-03-17', store: false, max_completion_tokens: 150, reasoning_effort: 'none', messages,
  response_format: { type: 'json_schema', json_schema: { name: 'upload_face', strict: true, schema: { type: 'object' } } } };

const png = () => new Blob([Buffer.from(PHOTO, 'base64')], { type: 'image/png' });
function paintForm(images = 4, extra?: [string, string]) {
  const form = new FormData();
  for (const [k, v] of Object.entries({ model: 'gpt-image-2.6-sunburst', quality: 'high', size: '768x1152', background: 'opaque',
    output_format: 'png', n: '1', complexity: 'low', prompt: 'paint' })) form.append(k, v);
  for (let i = 0; i < images; i++) form.append('image[]', png(), `i${i}.png`);
  form.append('mask', png(), 'mask.png');
  if (extra) form.append(...extra);
  return form;
}
function sheetForm() {
  const form = new FormData();
  for (const [k, v] of Object.entries({ model: 'gpt-image-2.6-sunburst', quality: 'medium', complexity: 'high', size: '1024x1024',
    output_format: 'png', n: '1', prompt: 'sheet' })) form.append(k, v);
  form.append('image[]', png(), 'photo.png');
  form.append('image[]', png(), 'style.png');
  return form;
}
const post = (body: object) => ({ method: 'POST', body: JSON.stringify(body) });
const listed: [string, string, object][] = [
  ['openai-chat-sol61-review', chat, identityReview], ['openai-chat-sol61-review', chat, strictReview],
  ['openai-chat-sol61-review', chat, softReview], ['openai-chat-sol61-review', chat, playerChoice],
  ['openai-responses-sol61-background-review', responses, background],
  ['openai-responses-sol61-background-review', responses, structuredBackground],
  ['openai-chat-sol56-repair-diagnosis', chat, diagnosis],
  ['openai-moderations-photo-safety', moderations, moderation], ['openai-chat-photo-safety-face', chat, face],
];

let wire: ReturnType<typeof vi.fn>;
beforeEach(() => {
  for (const k of Object.keys(settings)) delete settings[k];
  Object.assign(settings, { APP_ENV: 'production', PAYMENT_PROVIDER: 'payplus', GENERATION_PROVIDER: 'openai' });
  vi.stubEnv('CHILD_PROVIDER_GRANT', VERSION);
  state.record = approved;
  wire = vi.fn(async () => new Response('{}'));
  vi.stubGlobal('fetch', wire);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function refusedEverywhere(url: string, init: RequestInit) {
  await expect(privateProviderFetch(url, init)).rejects.toThrow('CHILD_PROVIDER_AUTHORITY_REQUIRED');
  await expect(trialDiagnosisFetch(url, init)).rejects.toThrow('CHILD_PROVIDER_AUTHORITY_REQUIRED');
  await expect(grantedChildTransport(url, init)).rejects.toThrow('CHILD_PROVIDER_AUTHORITY_REQUIRED');
}

describe('real-child provider grant: unapproved', () => {
  it('ships the production-parity record unapproved by default or with every approval field set', () => {
    const fields = [SHIPPED.approvedBy, SHIPPED.approvedAt, SHIPPED.decision];
    expect(fields.every(v => v === null) || fields.every(v => typeof v === 'string' && v.length > 0)).toBe(true);
    expect(SHIPPED.routes).toBe(PRODUCTION_PARITY_ROUTES);
  });
  it('refuses every listed route, even in production with the exact env version', async () => {
    state.record = unapproved;
    for (const [, url, body] of listed) await refusedEverywhere(url, post(body));
    expect(childImageEditGranted(paintForm())).toBe(false);
    expect(childImageEditGranted(sheetForm())).toBe(false);
    expect(approvedTrialTransport()).toBe(false);
    expect(wire).not.toHaveBeenCalled();
  });
  it.each([{ approvedBy: null }, { approvedAt: null }, { decision: null }, { approvedBy: ' ' }, { decision: '' },
    { approvedAt: 'yesterday' }, { approvedAt: '2026-13-45' }, { routes: [] }])('refuses a partly approved record %o', async part => {
    state.record = { ...approved, ...part };
    for (const [, url, body] of listed) await refusedEverywhere(url, post(body));
    expect(childImageEditGranted(paintForm())).toBe(false);
    expect(wire).not.toHaveBeenCalled();
  });
});

describe('real-child provider grant: test-only approved record', () => {
  it('allows exactly the listed routes, each through its own transport', async () => {
    for (const [id, url, body] of listed) expect(grantedChildRouteId(url, post(body))).toBe(id);
    for (const [, url, body] of listed) await privateProviderFetch(url, post(body));
    expect(wire).toHaveBeenCalledTimes(listed.length);
    for (const call of wire.mock.calls) expect(call[1]).toMatchObject({ redirect: 'error' });
    await trialDiagnosisFetch(chat, post(diagnosis));
    await grantedChildTransport(moderations, post(moderation));
    await grantedChildTransport(chat, post(face));
    expect(wire).toHaveBeenCalledTimes(listed.length + 3);
    expect(childImageEditGranted(paintForm())).toBe(true);
    expect(childImageEditGranted(paintForm(1))).toBe(true);
    expect(childImageEditGranted(sheetForm())).toBe(true);
    // The diagnosis transport carries the diagnosis question only.
    await expect(trialDiagnosisFetch(chat, post(identityReview))).rejects.toThrow('CHILD_PROVIDER_AUTHORITY_REQUIRED');
  });

  it.each([
    ['no env version', undefined], ['another env version', 'prod-parity-77e5c20c/v2'], ['a padded env version', ` ${VERSION}`],
    ['an empty env version', ''],
  ])('refuses %s', async (_, value) => {
    if (value === undefined) vi.stubEnv('CHILD_PROVIDER_GRANT', undefined as unknown as string);
    else vi.stubEnv('CHILD_PROVIDER_GRANT', value);
    for (const [, url, body] of listed) await refusedEverywhere(url, post(body));
    expect(childImageEditGranted(paintForm())).toBe(false);
    expect(wire).not.toHaveBeenCalled();
  });

  it.each(['qa', 'development', 'test', ''])('refuses outside production (APP_ENV=%s)', async appEnv => {
    settings.APP_ENV = appEnv;
    for (const [, url, body] of listed) expect(grantedChildRouteId(url, post(body))).toBeNull();
    await refusedEverywhere(chat, post(diagnosis));
    await refusedEverywhere(moderations, post(moderation));
    expect(childImageEditGranted(paintForm())).toBe(false);
    expect(wire).not.toHaveBeenCalled();
  });

  it.each([
    ['wrong model', chat, { ...identityReview, model: 'gpt-6.1-sol-2027' }],
    ['wrong diagnosis model', chat, { ...diagnosis, model: 'gpt-5.6-sol-pro' }],
    ['the older diagnosis effort', chat, { ...diagnosis, reasoning_effort: 'low', max_completion_tokens: 2200 }],
    ['wrong moderation model', moderations, { ...moderation, model: 'text-moderation-latest' }],
    ['wrong face model', chat, { ...face, model: 'gpt-5.4-2026-03-05' }],
    ['wrong background model', responses, { ...background, model: 'gpt-5.6-sol' }],
    ['store:true on chat', chat, { ...identityReview, store: true }],
    ['store:true on responses', responses, { ...background, store: true }],
    ['store:true on diagnosis', chat, { ...diagnosis, store: true }],
    ['store:true on the face check', chat, { ...face, store: true }],
    ['store missing', chat, (({ store: _, ...rest }) => rest)(identityReview)],
    ['a foreground response', responses, { ...background, background: false }],
    ['a priority tier', chat, { ...identityReview, service_tier: 'priority' }],
    ['a Flex chat request', chat, { ...identityReview, service_tier: 'flex' }],
    ['low effort on chat', chat, { ...identityReview, reasoning_effort: 'low' }],
    ['a larger diagnosis', chat, { ...diagnosis, max_completion_tokens: 4001 }],
    ['a non-strict schema', chat, { ...identityReview, response_format: { type: 'json_schema', json_schema: { name: 'x', strict: false, schema: {} } } }],
    ['a non-strict background schema', responses, { ...background, text: { format: { type: 'json_schema', name: 'x', schema: {} } } }],
    ['a plain text answer', chat, { ...identityReview, response_format: { type: 'text' } }],
    ['an extra key (tools)', chat, { ...identityReview, tools: [{ type: 'web_search' }] }],
    ['an extra key (metadata)', responses, { ...background, metadata: { child: 'x' } }],
    ['a stored conversation', responses, { ...background, previous_response_id: 'resp_1' }],
    ['an extra moderation key', moderations, { ...moderation, store: true }],
  ])('refuses %s', async (_, url, body) => {
    expect(grantedChildRouteId(url, post(body))).toBeNull();
    await expect(privateProviderFetch(url, post(body))).rejects.toThrow('CHILD_PROVIDER_AUTHORITY_REQUIRED');
    await expect(grantedChildTransport(url, post(body))).rejects.toThrow('CHILD_PROVIDER_AUTHORITY_REQUIRED');
    expect(wire).not.toHaveBeenCalled();
  });

  it('never lets the source photo reach an endpoint the record does not list', async () => {
    const elsewhere = [
      'https://api.anthropic.com/v1/messages', 'https://api.anthropic.com/v1/messages/batches',
      'https://api.openai.com/v1/images/generations', 'https://api.openai.com/v1/files', 'https://api.openai.com/v1/uploads',
      'https://api.openai.com/v1/batches', 'https://api.openai.com/v1/embeddings', 'https://api.openai.com/v1/realtime',
      'https://api.openai.com/v1/chat/completions?x=1', 'https://api.openai.com/v1/responses/', 'https://api.openai.com/v1/responses/resp_1',
      'http://api.openai.com/v1/chat/completions', 'https://api.openai.com.example.net/v1/chat/completions',
      'https://example.com/v1/moderations', 'https://API.OPENAI.COM/v1/moderations',
    ];
    for (const url of elsewhere) {
      for (const [, , body] of listed) await refusedEverywhere(url, post(body));
      expect(grantedChildRouteId(url, { method: 'POST', body: paintForm() })).toBeNull();
      await expect(grantedChildTransport(url, { method: 'POST', body: paintForm() })).rejects.toThrow();
    }
    // A listed body sent to a different listed endpoint is still refused.
    await refusedEverywhere(responses, post(identityReview));
    await refusedEverywhere(moderations, post(face));
    await refusedEverywhere(edits, post(identityReview));
    expect(grantedChildRouteId(chat, { method: 'POST', body: paintForm() })).toBeNull();
    expect(wire).not.toHaveBeenCalled();
  });

  it('refuses requests the check cannot read exactly', async () => {
    const raw = JSON.stringify(identityReview);
    // A duplicate key, extra whitespace or another method never passes.
    await refusedEverywhere(chat, { method: 'POST', body: raw.replace('"store":false', '"store":true,"store":false') });
    await refusedEverywhere(chat, { method: 'POST', body: JSON.stringify(identityReview, null, 1) });
    await refusedEverywhere(chat, { method: 'PUT', body: raw });
    await refusedEverywhere(chat, { method: 'post', body: raw });
    await expect(privateProviderFetch(new Request(chat, { method: 'POST', body: raw }))).rejects.toThrow();
    await expect(grantedChildTransport(new Request(chat, { method: 'POST', body: raw }))).rejects.toThrow();
    await refusedEverywhere(chat, { method: 'POST', body: new Blob([raw]) });
    expect(wire).not.toHaveBeenCalled();
  });

  it('checks every image edit field', () => {
    expect(childImageEditGranted(paintForm(5))).toBe(false);
    expect(childImageEditGranted(paintForm(0))).toBe(false);
    expect(childImageEditGranted(paintForm(4, ['input_fidelity', 'high']))).toBe(false);
    expect(childImageEditGranted(paintForm(4, ['user', 'child']))).toBe(false);
    expect(childImageEditGranted(paintForm(4, ['model', 'gpt-image-2.6-sunburst']))).toBe(false);
    expect(childImageEditGranted(paintForm(4, ['mask', 'text']))).toBe(false);
    const extraMask = paintForm(); extraMask.append('mask', png(), 'mask2.png');
    expect(childImageEditGranted(extraMask)).toBe(false);
    for (const [name, value] of [['model', 'gpt-image-2'], ['model', 'gpt-image-1'], ['n', '2'], ['output_format', 'jpeg']] as const) {
      const form = paintForm(); form.set(name, value);
      expect(childImageEditGranted(form)).toBe(false);
    }
    const textImage = sheetForm(); textImage.append('image[]', 'https://example.com/photo.png');
    expect(childImageEditGranted(textImage)).toBe(false);
    expect(grantedChildRouteId('https://api.openai.com/v1/images/generations', { method: 'POST', body: sheetForm() })).toBeNull();
  });
});

describe('the synthetic QA trial is unchanged by an approved grant', () => {
  const source = Buffer.from('synthetic-input');
  const trial = { APP_ENV: 'qa', PAYMENT_PROVIDER: 'mock', GENERATION_PROVIDER: 'openai', GENERATION_ENABLED: 'on',
    GENERATION_MODEL: 'gpt-image-2.6-sunburst', LOCAL_PATCH_IDENTITY_SOURCE: 'face-crop-v1', QA_IMAGE26_TRIAL: 'synthetictrial001',
    QA_IMAGE26_SYNTHETIC_SHA256: createHash('sha256').update(source).digest('hex') };
  const qaBackground = { ...background, text: { format: { type: 'json_schema', strict: true } } };

  it.each([['approved', () => approved], ['unapproved', () => unapproved]])('keeps the QA routes with an %s record', async (_, record) => {
    state.record = record();
    Object.assign(settings, trial);
    expect(approvedTrialTransport(source)).toBe(true);
    expect(approvedTrialTransport(Buffer.from('a real photo'))).toBe(false);
    // What QA refused before it still refuses: no moderation, photo-safety, Flex json_object background or diagnosis via the review transport.
    await expect(privateProviderFetch(chat, post(diagnosis))).rejects.toThrow('CHILD_PROVIDER_AUTHORITY_REQUIRED');
    await expect(privateProviderFetch(responses, post(background))).rejects.toThrow('CHILD_PROVIDER_AUTHORITY_REQUIRED');
    await expect(privateProviderFetch(moderations, post(moderation))).rejects.toThrow('CHILD_PROVIDER_AUTHORITY_REQUIRED');
    await expect(grantedChildTransport(moderations, post(moderation))).rejects.toThrow('CHILD_PROVIDER_AUTHORITY_REQUIRED');
    await expect(grantedChildTransport(chat, post(face))).rejects.toThrow('CHILD_PROVIDER_AUTHORITY_REQUIRED');
    await expect(trialDiagnosisFetch(chat, post(identityReview))).rejects.toThrow('CHILD_PROVIDER_AUTHORITY_REQUIRED');
    expect(childImageEditGranted(paintForm())).toBe(false);
    expect(wire).not.toHaveBeenCalled();
    // What QA allowed before it still allows.
    await privateProviderFetch(chat, post(identityReview));
    await privateProviderFetch(responses, post(qaBackground));
    await trialDiagnosisFetch(chat, post(diagnosis));
    expect(wire).toHaveBeenCalledTimes(3);
  });
});
