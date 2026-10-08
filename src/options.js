import { ApiError } from './errors.js';
export const LAYERS = ['0.12mm', '0.20mm', '0.28mm'];
export const FINISHES = ['Standard Raw Print', 'Hand-Sanded & Smoothed', 'Primer Coated & Ready to Paint'];
function invalid(message) { throw new ApiError(400, 'INVALID_OPTIONS', message); }
export function parseOptions(body) {
  const allowed = ['infill', 'layer_height', 'filament_color', 'finish', 'quantity'];
  for (const [key, value] of Object.entries(body)) {
    if (!allowed.includes(key) || typeof value !== 'string') invalid(`Invalid field: ${key}`);
  }
  const infill = Number(body.infill ?? 20);
  const quantity = Number(body.quantity ?? 1);
  const layer_height = body.layer_height ?? '0.20mm';
  const filament_color = body.filament_color ?? 'black';
  const finish = body.finish ?? FINISHES[0];
  if (!Number.isInteger(infill) || infill < 0 || infill > 100) invalid('infill must be an integer from 0 to 100.');
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) invalid('quantity must be an integer from 1 to 100.');
  if (!LAYERS.includes(layer_height)) invalid('Unsupported layer_height.');
  if (!['black', 'white', 'grey', 'special'].includes(filament_color)) invalid('Unsupported filament_color.');
  if (!FINISHES.includes(finish)) invalid('Unsupported finish.');
  return { infill, quantity, layer_height, filament_color, finish };
}
export function validateModel(file) {
  if (!file?.buffer?.length) throw new ApiError(400, 'MISSING_FILE', 'Provide a nonempty STL file in the file field.');
  if (!file.originalname.toLowerCase().endsWith('.stl')) {
    throw new ApiError(415, 'UNSUPPORTED_FORMAT', 'This initial API supports STL only.');
  }
  const data = file.buffer;
  // Binary STL: 80-byte header, triangle count, then 50 bytes per triangle.
  if (data.length >= 84) {
    const triangles = data.readUInt32LE(80);
    if (triangles > 0 && triangles <= 1000000 && data.length === 84 + triangles * 50) return;
  }
  const text = data.toString('utf8');
  if (/^\s*solid\b/i.test(text) && /\bfacet\s+normal\b/i.test(text) && /\bvertex\s+[-+\d.]/i.test(text) && /\bendsolid\b/i.test(text)) return;
  throw new ApiError(422, 'INVALID_MODEL', 'The file does not have a supported STL structure.');
}
