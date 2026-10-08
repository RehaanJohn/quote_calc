import express from 'express';
import multer from 'multer';
import { createHash, timingSafeEqual } from 'node:crypto';
import { ApiError } from './errors.js';
import { parseOptions, validateModel, LAYERS } from './options.js';
import { calculatePrice } from './pricing.js';
import { SliceCache } from './cache.js';
export function createApp({ slice, getPresets, pricing, origins = [], token = '', maxConcurrent = 1, cache = new SliceCache() }) {
  const app = express();
  app.disable('x-powered-by');
  let active = 0;
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const origin = req.get('Origin');
    if (origin && !origins.includes(origin)) return next(new ApiError(403, 'ORIGIN_NOT_ALLOWED', 'Origin is not allowed.'));
    if (origin) { res.set('Access-Control-Allow-Origin', origin); res.vary('Origin'); }
    res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.get('/health', (req, res) => res.json({ status: 'ok', service: 'quote_calc' }));
  app.get('/ready', async (req, res, next) => {
    try { await Promise.all(LAYERS.map(layer => getPresets(layer))); res.json({ status: 'ready', presets: 'configured' }); } catch (error) { next(error); }
  });
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024, files: 1, fields: 5, parts: 6, fieldSize: 256 },
    fileFilter(req, file, done) {
      done(file.originalname.toLowerCase().endsWith('.stl') ? null : new ApiError(415, 'UNSUPPORTED_FORMAT', 'This initial API supports STL only.'), true);
    } }).single('file');
  const authorize = (req, res, next) => {
    if (token) {
      const actual = createHash('sha256').update(req.get('Authorization') ?? '').digest();
      const expected = createHash('sha256').update(`Bearer ${token}`).digest();
      if (!timingSafeEqual(actual, expected)) return next(new ApiError(401, 'UNAUTHORIZED', 'A valid bearer token is required.'));
    }
    next();
  };
  // Admission before body parsing bounds upload memory and active native processes.
  const admit = (req, res, next) => {
    if (active >= maxConcurrent) { res.set('Retry-After', '5'); return next(new ApiError(429, 'SERVICE_BUSY', 'The slicer is busy. Retry shortly.')); }
    active++;
    let responseDone = false;
    let workDone = false;
    let released = false;
    const release = () => { if (responseDone && workDone && !released) { released = true; active--; } };
    res.locals.finishWork = () => { workDone = true; release(); };
    res.once('close', () => { responseDone = true; release(); });
    req.once('aborted', () => res.locals.finishWork());
    next();
  };
  app.post('/api/quote/slice', authorize, admit, upload, async (req, res, next) => {
    try {
      const options = parseOptions(req.body ?? {});
      validateModel(req.file);
      const presets = await getPresets(options.layer_height);
      const key = createHash('sha256').update(req.file.buffer).update(JSON.stringify([options.infill, options.layer_height, presets.fingerprint])).digest('hex');
      let metrics = cache.get(key);
      const cached = !!metrics;
      if (!metrics) {
        metrics = await slice(req.file.buffer, presets, options);
        if (![metrics.print_time_seconds, metrics.filament_grams].every(value => Number.isFinite(value) && value > 0)) throw new ApiError(502, 'INVALID_SLICE_OUTPUT', 'Slicer estimates are invalid.');
        cache.set(key, metrics);
      }
      res.json({ success: true, cached, metrics: { ...metrics, print_time_hours: metrics.print_time_seconds / 3600,
        print_time_formatted: `${Math.floor(metrics.print_time_seconds / 3600)}h ${Math.floor(metrics.print_time_seconds % 3600 / 60)}m` },
        pricing: calculatePrice(metrics, options, pricing), quantity: options.quantity,
        estimate_basis: 'one model per print; quantity multiplies unit price', settings: options });
    } catch (error) { next(error); }
    finally { res.locals.finishWork(); }
  });
  app.use((req, res, next) => next(new ApiError(404, 'NOT_FOUND', 'Endpoint not found.')));
  app.use((error, req, res, next) => {
    res.locals.finishWork?.();
    if (error instanceof multer.MulterError) error = new ApiError(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400, error.code, 'Upload exceeds limits or contains unexpected fields.');
    if (!(error instanceof ApiError)) { console.error(error); error = new ApiError(500, 'INTERNAL_ERROR', 'Quote calculation failed.'); }
    if (!res.headersSent && !res.destroyed) res.status(error.status).json({ success: false, error: { code: error.code, message: error.message } });
  });
  return app;
}
