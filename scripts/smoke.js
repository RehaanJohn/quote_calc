// Usage: node scripts/smoke.js https://your-service.up.railway.app
const endpoint = (process.argv[2] ?? 'http://localhost:8080').replace(/\/+$/, '');
const headers = process.env.QUOTE_API_TOKEN ? { Authorization: `Bearer ${process.env.QUOTE_API_TOKEN}` } : {};
const ready = await fetch(`${endpoint}/ready`, { signal: AbortSignal.timeout(10000) });
if (!ready.ok) throw new Error(`Preset readiness failed: HTTP ${ready.status}`);
const vertices = [[0,0,0],[20,0,0],[20,20,0],[0,20,0],[0,0,20],[20,0,20],[20,20,20],[0,20,20]];
const faces = [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]];
const model = Buffer.alloc(84 + faces.length * 50);
model.write('QuoteCalc 20mm smoke cube');
model.writeUInt32LE(faces.length, 80);
faces.forEach((face, i) => {
  face.forEach((vertex, j) => vertices[vertex].forEach((coordinate, k) => model.writeFloatLE(coordinate, 84 + i * 50 + 12 + j * 12 + k * 4)));
});
for (const layer of ['0.12mm', '0.20mm', '0.28mm']) {
  const body = new FormData();
  body.set('file', new Blob([model]), 'cube.stl');
  body.set('layer_height', layer);
  body.set('infill', '20');
  const response = await fetch(`${endpoint}/api/quote/slice`, { method: 'POST', body, headers, signal: AbortSignal.timeout(150000) });
  const result = await response.json();
  if (!response.ok || !result.success) throw new Error(`Slice failed at ${layer}: ${JSON.stringify(result)}`);
  console.log(layer, JSON.stringify({ metrics: result.metrics, pricing: result.pricing, cached: result.cached }));
}
