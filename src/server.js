import { resolve } from 'node:path';
import { createApp } from './app.js';
import { createSlicer } from './slicer.js';
import { loadPresets } from './presets.js';
import { loadPricing } from './pricing.js';
import { SliceCache } from './cache.js';
function positiveInt(name, fallback) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer.`);
  return value;
}
const manifest = resolve(process.env.PRESETS_MANIFEST ?? './presets/manifest.json');
const config = { orcaBin: process.env.ORCA_BIN ?? 'orca-slicer', useXvfb: process.env.ORCA_USE_XVFB === 'true', timeoutMs: positiveInt('SLICE_TIMEOUT_MS', 120000) };
const app = createApp({ slice: createSlicer(config), getPresets: layer => loadPresets(manifest, layer),
  pricing: await loadPricing(resolve(process.env.PRICING_FILE ?? './config/pricing.json')),
  origins: (process.env.CORS_ORIGINS ?? 'http://localhost:3000').split(',').map(v => v.trim()).filter(Boolean),
  token: process.env.QUOTE_API_TOKEN ?? '', maxConcurrent: positiveInt('MAX_CONCURRENT_SLICES', 1),
  cache: new SliceCache({ ttlMs: positiveInt('CACHE_TTL_MS', 3600000), maxEntries: positiveInt('CACHE_MAX_ENTRIES', 100) }) });
const server = app.listen(positiveInt('PORT', 8080), '0.0.0.0', () => console.log('QuoteCalc listening on', server.address().port));
server.requestTimeout = config.timeoutMs + 30000;
server.headersTimeout = 30000;
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), config.timeoutMs + 5000).unref();
});
