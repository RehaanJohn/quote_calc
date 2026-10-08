import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import AdmZip from 'adm-zip';
import { resolvePreset, importBundle } from '../scripts/import-presets.js';
import { loadPresets } from '../src/presets.js';

test('resolves inherited fields while preserving overrides, and rejects missing bases and cycles', () => {
  const index = new Map([['base', { name: 'base', wall_loops: '2', speed: '100' }], ['child', { name: 'child', inherits: 'base', wall_loops: '3' }]]);
  assert.deepEqual(resolvePreset('child', index), { name: 'child', wall_loops: '3', speed: '100' });
  assert.throws(() => resolvePreset('missing', index), /Missing inherited preset/);
  index.set('base', { inherits: 'child' });
  assert.throws(() => resolvePreset('child', index), /inheritance cycle/);
});

test('imports a printer bundle, normalizes CLI metadata, and derives supported layer heights', async t => {
  const work = await mkdtemp(join(tmpdir(), 'quote-import-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const vendor = join(work, 'vendor');
  const out = join(work, 'out');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(vendor);
  await writeFile(join(vendor, 'process.json'), JSON.stringify({ name: 'base-process', type: 'process', speed: '50', wall_loops: '2' }));
  await writeFile(join(vendor, 'filament.json'), JSON.stringify({ name: 'base-pla', type: 'filament', filament_density: ['1.24'] }));
  const bundle = new AdmZip();
  const profiles = {
    'printer/printer.json': { name: 'Ender', from: 'System', nozzle_diameter: ['0.4'] },
    'process/fineeee.json': { name: 'fineeee', inherits: 'base-process', layer_height: '0.12', wall_loops: '3' },
    'filament/main.json': { name: 'Creality Generic PLA- main', inherits: 'base-pla', filament_flow_ratio: ['0.98'] },
    'bundle_structure.json': { printer_preset_name: 'Ender' },
  };
  for (const [name, value] of Object.entries(profiles)) bundle.addFile(name, Buffer.from(JSON.stringify(value)));
  const path = join(work, 'test.orca_printer'); bundle.writeZip(path);
  await importBundle({ bundlePath: path, vendorDirectory: vendor, outputDirectory: out });
  const manifest = { machine: 'machine/default.json', filament: 'filament/pla.json', process: { '0.12mm': 'process/fine.json', '0.20mm': 'process/standard.json', '0.28mm': 'process/draft.json' } };
  await writeFile(join(out, 'manifest.json'), JSON.stringify(manifest));
  for (const height of ['0.12mm', '0.20mm', '0.28mm']) {
    const presets = await loadPresets(join(out, 'manifest.json'), height);
    const [machine, process, filament] = presets.contents.map(data => JSON.parse(data));
    assert.equal(machine.type, 'machine'); assert.equal(machine.from, 'system');
    assert.equal(process.layer_height, height.replace('mm', '')); assert.equal(process.wall_loops, '3'); assert.equal(process.speed, '50');
    assert.equal(process.inherits, undefined);
    assert.deepEqual(filament.filament_density, ['1.24']); assert.deepEqual(filament.filament_flow_ratio, ['0.98']);
  }
  const source = JSON.parse(await readFile(join(out, 'provenance.json')));
  assert.equal(source.source_process, 'fineeee');
});
