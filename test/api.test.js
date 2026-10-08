import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { loadPricing } from '../src/pricing.js';
import { ApiError } from '../src/errors.js';

const pricing = await loadPricing(new URL('../config/pricing.json', import.meta.url));
const stl = Buffer.alloc(134);
stl.writeUInt32LE(1, 80);
const metrics = { filament_grams: 48.3, print_time_seconds: 4320 };

async function start(t, overrides = {}) {
  const server = createApp({ pricing, getPresets: async () => ({ fingerprint: 'preset-v1' }), slice: async () => metrics,
    origins: ['http://localhost:3000'], ...overrides }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return `http://127.0.0.1:${server.address().port}`;
}
function form(fields = {}, data = stl, name = 'model.stl') {
  const body = new FormData();
  if (data !== null) body.set('file', new Blob([data]), name);
  for (const [key, value] of Object.entries(fields)) body.set(key, String(value));
  return body;
}
const quote = (url, body = form(), headers = {}) => fetch(`${url}/api/quote/slice`, { method: 'POST', body, headers });

test('quotes a multipart upload and reuses metrics while repricing finish/quantity/color', async t => {
  let calls = 0;
  const url = await start(t, { slice: async () => { calls++; return metrics; } });
  const first = await quote(url);
  assert.equal(first.status, 200);
  const result = await first.json();
  assert.equal(result.cached, false);
  assert.equal(result.metrics.print_time_hours, 1.2);
  assert.equal(result.pricing.unit_price, 419);
  assert.equal(result.pricing.total, 498);
  const changed = await (await quote(url, form({ quantity: 2, finish: 'Hand-Sanded & Smoothed', filament_color: 'special' }))).json();
  assert.equal(changed.cached, true);
  assert.equal(changed.pricing.unit_price, 569);
  assert.equal(changed.pricing.subtotal, 1138);
  assert.equal(calls, 1);
  await quote(url, form({ infill: 50 }));
  await quote(url, form({ layer_height: '0.12mm' }));
  assert.equal(calls, 3);
});

test('cache invalidates when presets change', async t => {
  let revision = 1;
  let calls = 0;
  const url = await start(t, { getPresets: async () => ({ fingerprint: String(revision) }), slice: async () => { calls++; return metrics; } });
  await quote(url);
  revision++;
  assert.equal((await (await quote(url)).json()).cached, false);
  assert.equal(calls, 2);
});

test('rejects invalid input and releases admission capacity after each rejection', async t => {
  const url = await start(t);
  for (const [body, status] of [
    [form({ infill: '20; rm -rf /' }), 400], [form({ quantity: 0 }), 400],
    [form({ layer_height: '0.99mm' }), 400], [form({ finish: 'unknown' }), 400],
    [form({ mystery: 'x' }), 400], [form({}, null), 400],
    [form({}, stl, 'file.3mf'), 415], [form({}, Buffer.from('invalid')), 422],
  ]) assert.equal((await quote(url, body)).status, status);
  assert.equal((await quote(url)).status, 200);
});

test('rejects duplicate multipart fields, oversized uploads, and multiple files', async t => {
  const url = await start(t);
  const duplicate = form({ quantity: 1 });
  duplicate.append('quantity', '2');
  assert.equal((await quote(url, duplicate)).status, 400);
  const multiple = form();
  multiple.append('file', new Blob([stl]), 'second.stl');
  assert.equal((await quote(url, multiple)).status, 400);
  assert.equal((await quote(url, form({}, Buffer.alloc(50 * 1024 * 1024 + 1)))).status, 413);
  assert.equal((await quote(url)).status, 200);
});

test('enforces origin allowlist, preflight and optional server token', async t => {
  const url = await start(t, { token: 'server-secret' });
  assert.equal((await quote(url)).status, 401);
  const headers = { Authorization: 'Bearer server-secret', Origin: 'http://localhost:3000' };
  const allowed = await quote(url, form(), headers);
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get('Access-Control-Allow-Origin'), headers.Origin);
  assert.equal((await quote(url, form(), { ...headers, Origin: 'https://evil.example' })).status, 403);
  const preflight = await fetch(`${url}/api/quote/slice`, { method: 'OPTIONS', headers: { Origin: headers.Origin } });
  assert.equal(preflight.status, 204);
});

test('liveness works while unconfigured readiness and slicing return 503', async t => {
  const url = await start(t, { getPresets: async () => { throw new ApiError(503, 'PRESETS_NOT_CONFIGURED', 'Missing presets'); } });
  assert.equal((await fetch(`${url}/health`)).status, 200);
  assert.equal((await fetch(`${url}/ready`)).status, 503);
  assert.equal((await quote(url)).status, 503);
});

test('rejects excess concurrent jobs and recovers when the running job ends', async t => {
  let finish;
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const wait = new Promise(resolve => { finish = resolve; });
  const url = await start(t, { slice: async () => { entered(); await wait; return metrics; } });
  const pending = quote(url);
  await started;
  const busy = await quote(url);
  assert.equal(busy.status, 429);
  assert.equal(busy.headers.get('Retry-After'), '5');
  finish();
  assert.equal((await pending).status, 200);
  assert.equal((await quote(url)).status, 200);
});

test('disconnect during slicing holds capacity until the native job finishes', async t => {
  let finish;
  let entered;
  let done;
  const started = new Promise(resolve => { entered = resolve; });
  const finished = new Promise(resolve => { done = resolve; });
  const wait = new Promise(resolve => { finish = resolve; });
  const url = await start(t, { slice: async () => { entered(); await wait; done(); return metrics; } });
  const controller = new AbortController();
  const pending = fetch(`${url}/api/quote/slice`, { method: 'POST', body: form(), signal: controller.signal }).catch(() => {});
  await started;
  controller.abort();
  await pending;
  assert.equal((await quote(url)).status, 429);
  finish();
  await finished;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await quote(url)).status, 200);
});

test('failed slices are not cached', async t => {
  let calls = 0;
  const url = await start(t, { slice: async () => { if (++calls === 1) throw new ApiError(504, 'SLICE_TIMEOUT', 'Timeout'); return metrics; } });
  assert.equal((await quote(url)).status, 504);
  const result = await (await quote(url)).json();
  assert.equal(result.cached, false);
  assert.equal(calls, 2);
});
