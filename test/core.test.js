import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { parseDuration, parseGcode, parseSliceInfo, parseOutput } from '../src/parser.js';
import { calculatePrice, loadPricing } from '../src/pricing.js';
import { parseOptions, validateModel } from '../src/options.js';
import { SliceCache } from '../src/cache.js';
import { loadPresets } from '../src/presets.js';
import { createSlicer, runCommand } from '../src/slicer.js';

const pricing = await loadPricing(new URL('../config/pricing.json', import.meta.url));
const xml = `<config><plate><metadata key="prediction" value="4320"/><metadata key="weight" value="48.3"/><filament id="1" used_g="40"/><filament id="2" used_g="8.3"/></plate></config>`;
const gcode = '; estimated printing time (normal mode) = 1h 12m\n; filament used [g] = 40, 8.3\n';
async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'quote-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('parses metadata attributes and adds material and runtime across plates', () => {
  assert.deepEqual(parseSliceInfo(xml), { print_time_seconds: 4320, filament_grams: 48.3 });
  const multiple = xml.replace('</config>', '<plate><metadata key="prediction" value="3600"/><metadata key="weight" value="10"/></plate></config>');
  assert.deepEqual(parseSliceInfo(multiple), { print_time_seconds: 7920, filament_grams: 58.3 });
  assert.deepEqual(parseSliceInfo('<plate><prediction>60</prediction><weight>1.5</weight></plate>'), { print_time_seconds: 60, filament_grams: 1.5 });
});

test('parses normal-mode G-code, multi-filament grams and day/hour/minute/second duration', () => {
  assert.deepEqual(parseGcode(gcode), { print_time_seconds: 4320, filament_grams: 48.3 });
  assert.equal(parseDuration('1d 2h 3m 4s'), 93784);
  assert.equal(parseDuration('5420'), 5420);
  assert.ok(Number.isNaN(parseDuration('1h nonsense')));
});

test('rejects missing, zero, negative, malformed, and entity-based metrics', () => {
  for (const value of ['', '<plate><prediction>0</prediction><weight>1</weight></plate>', '<plate><prediction>60</prediction><weight>-1</weight></plate>', '<broken>', '<!DOCTYPE a [<!ENTITY x "60">]><plate><prediction>&x;</prediction></plate>']) {
    assert.throws(() => parseSliceInfo(value), { code: 'INVALID_SLICE_OUTPUT' });
  }
  assert.throws(() => parseSliceInfo('<plate><prediction>60</prediction><filament used_g="-1"/><filament used_g="2"/></plate>'), { code: 'INVALID_SLICE_OUTPUT' });
  assert.throws(() => parseGcode('; estimated printing time = 1h\n; filament used [g] = invalid'), { code: 'INVALID_SLICE_OUTPUT' });
});

test('reads a sliced 3MF and falls back to its G-code if XML metadata is invalid', async t => {
  const dir = await temporary(t);
  const path = join(dir, 'result.3mf');
  const zip = new AdmZip();
  zip.addFile('Metadata/slice_info.config', Buffer.from(xml));
  zip.writeZip(path);
  assert.deepEqual(await parseOutput(path), { print_time_seconds: 4320, filament_grams: 48.3 });
  zip.updateFile('Metadata/slice_info.config', Buffer.from('<config/>'));
  zip.addFile('Metadata/plate_1.gcode', Buffer.from(gcode));
  zip.writeZip(path);
  assert.deepEqual(await parseOutput(path), { print_time_seconds: 4320, filament_grams: 48.3 });
});

test('pricing uses full precision, quality, finishing, color, and unit quantity', () => {
  const result = calculatePrice({ filament_grams: 48.3, print_time_seconds: 4320 }, parseOptions({ quantity: '2', layer_height: '0.12mm', finish: 'Primer Coated & Ready to Paint', filament_color: 'special' }), pricing);
  assert.equal(result.unit_price, 799);
  assert.equal(result.subtotal, 1598);
  assert.equal(result.shipping, 0);
  assert.equal(result.total, 1598);
  assert.equal(result.breakdown.material_cost, 313.95);
});

test('shipping threshold is strictly greater than 1200', () => {
  const policy = { ...pricing, material_rate_per_gram: 0, machine_rate_per_hour: 0, prep_fee_per_unit: 1200 };
  const options = parseOptions({});
  assert.equal(calculatePrice({ filament_grams: 1, print_time_seconds: 1 }, options, policy).shipping, 79);
  assert.equal(calculatePrice({ filament_grams: 1, print_time_seconds: 1 }, options, { ...policy, prep_fee_per_unit: 1201 }).shipping, 0);
});

test('cache expires metrics and evicts oldest unused entries', () => {
  let time = 0;
  const cache = new SliceCache({ ttlMs: 10, maxEntries: 2, now: () => time });
  cache.set('a', 1); cache.set('b', 2); assert.equal(cache.get('a'), 1);
  cache.set('c', 3); assert.equal(cache.get('b'), undefined);
  time = 10; assert.equal(cache.get('a'), undefined);
});

test('validates binary and ASCII STL structure', () => {
  const binary = Buffer.alloc(134); binary.writeUInt32LE(1, 80);
  validateModel({ originalname: 'model.STL', buffer: binary });
  validateModel({ originalname: 'model.stl', buffer: Buffer.from('solid test\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid test') });
  assert.throws(() => validateModel({ originalname: 'model.stl', buffer: binary.subarray(0, 100) }), { code: 'INVALID_MODEL' });
});

test('preset fingerprints change with settings and unresolved inheritance is rejected', async t => {
  const dir = await temporary(t);
  const manifest = join(dir, 'manifest.json');
  await writeFile(manifest, JSON.stringify({ machine: 'machine.json', filament: 'filament.json', process: { '0.20mm': 'process.json' } }));
  for (const name of ['machine', 'filament', 'process']) await writeFile(join(dir, `${name}.json`), JSON.stringify({ name }));
  const first = await loadPresets(manifest, '0.20mm');
  await writeFile(join(dir, 'process.json'), '{"layer_height":"0.20"}');
  const second = await loadPresets(manifest, '0.20mm');
  assert.notEqual(first.fingerprint, second.fingerprint);
  await writeFile(join(dir, 'process.json'), '{"inherits":"base"}');
  await assert.rejects(loadPresets(manifest, '0.20mm'), { code: 'PRESETS_NOT_CONFIGURED' });
});

test('process timeout, nonzero exit and missing executable return actionable errors', async () => {
  await assert.rejects(runCommand(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { timeoutMs: 100, cwd: tmpdir() }), { code: 'SLICE_TIMEOUT' });
  await assert.rejects(runCommand(process.execPath, ['-e', 'process.exit(1)'], { timeoutMs: 1000, cwd: tmpdir() }), { code: 'SLICE_FAILED' });
  await assert.rejects(runCommand('/does-not-exist/orca', [], { timeoutMs: 1000, cwd: tmpdir() }), { code: 'SLICER_UNAVAILABLE' });
});

test('slicer executes with snapshots, parses archive, and removes its working directory', async t => {
  const dir = await temporary(t);
  const executable = join(dir, 'fake-orca');
  const record = join(dir, 'record.json');
  const admZipPath = fileURLToPath(new URL('../node_modules/adm-zip/adm-zip.js', import.meta.url));
  await writeFile(executable, `#!${process.execPath}\nconst fs = require('node:fs');\nconst path = require('node:path');\nconst AdmZip = require(${JSON.stringify(admZipPath)});\nconst args = process.argv.slice(2);\nfs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({cwd:process.cwd(), args}));\nconst out = args[args.indexOf('--outputdir')+1];\nconst zip = new AdmZip();\nzip.addFile('Metadata/slice_info.config', Buffer.from(${JSON.stringify(xml)}));\nzip.writeZip(path.join(out,'result.3mf'));\n`, { mode: 0o755 });
  const slice = createSlicer({ orcaBin: executable, useXvfb: false, timeoutMs: 5000 });
  assert.deepEqual(await slice(Buffer.from('fixture'), { contents: [Buffer.from('{}'), Buffer.from('{}'), Buffer.from('{}')] }, parseOptions({ infill: '50' })), { print_time_seconds: 4320, filament_grams: 48.3 });
  const captured = JSON.parse(await readFile(record, 'utf8'));
  assert.equal(captured.args[captured.args.indexOf('--sparse-infill-density')+1], '50%');
  assert.equal(captured.args[captured.args.indexOf('--export-3mf')+1], 'result.3mf');
  await assert.rejects(access(captured.cwd), { code: 'ENOENT' });
});


test('slicer removes job files after a native failure', async t => {
  const dir = await temporary(t);
  const executable = join(dir, 'failing-orca');
  const record = join(dir, 'cwd.txt');
  await writeFile(executable, `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(record)}, process.cwd());\nprocess.exit(1);\n`, { mode: 0o755 });
  const slice = createSlicer({ orcaBin: executable, useXvfb: false, timeoutMs: 5000 });
  await assert.rejects(slice(Buffer.from('fixture'), { contents: [Buffer.from('{}'), Buffer.from('{}'), Buffer.from('{}')] }, parseOptions({})), { code: 'SLICE_FAILED' });
  await assert.rejects(access(await readFile(record, 'utf8')), { code: 'ENOENT' });
});
