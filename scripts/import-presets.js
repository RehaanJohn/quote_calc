import AdmZip from 'adm-zip';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export function resolvePreset(name, index, stack = []) {
  if (stack.includes(name)) throw new Error(`Preset inheritance cycle: ${[...stack, name].join(' -> ')}`);
  const source = index.get(name);
  if (!source) throw new Error(`Missing inherited preset: ${name}`);
  const parent = source.inherits ? resolvePreset(source.inherits, index, [...stack, name]) : {};
  const result = { ...parent, ...source };
  delete result.inherits;
  return result;
}

async function readProfileDirectory(directory, index) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await readProfileDirectory(path, index);
    else if (entry.isFile() && entry.name.endsWith('.json')) {
      const profile = JSON.parse(await readFile(path, 'utf8'));
      if (typeof profile.name === 'string') index.set(profile.name, profile);
    }
  }
}

export async function importBundle({ bundlePath, vendorDirectory, outputDirectory, processName = 'fineeee', filamentName = 'Creality Generic PLA- main' }) {
  const bytes = await readFile(bundlePath);
  const archive = new AdmZip(bytes);
  const index = new Map();
  await readProfileDirectory(vendorDirectory, index);
  const bundleProfiles = new Map();
  for (const entry of archive.getEntries()) {
    if (!/^(printer|process|filament)\/[^/]+\.json$/.test(entry.entryName)) continue;
    if (entry.header.size > 1024 * 1024) throw new Error('Preset JSON exceeds import limit.');
    const profile = JSON.parse(entry.getData().toString('utf8'));
    if (typeof profile.name !== 'string') throw new Error('Bundle preset is missing a name.');
    index.set(profile.name, profile);
    bundleProfiles.set(profile.name, entry.entryName);
  }
  const structure = archive.getEntry('bundle_structure.json');
  if (!structure || structure.header.size > 1024 * 1024) throw new Error('Missing or oversized bundle structure.');
  const metadata = JSON.parse(structure.getData().toString('utf8'));
  const machineName = metadata.printer_preset_name;
  for (const name of [machineName, processName, filamentName]) {
    if (!bundleProfiles.has(name)) throw new Error(`Selected profile is not in the bundle: ${name}`);
  }
  const machine = { ...resolvePreset(machineName, index), type: 'machine', from: 'system', instantiation: 'true' };
  const filament = { ...resolvePreset(filamentName, index), type: 'filament', from: 'system', instantiation: 'true' };
  const baseProcess = { ...resolvePreset(processName, index), type: 'process', from: 'system', instantiation: 'true' };
  const outputs = {
    'machine/default.json': machine,
    'filament/pla.json': filament,
  };
  for (const [name, height] of [['fine', '0.12'], ['standard', '0.20'], ['draft', '0.28']]) {
    outputs[`process/${name}.json`] = { ...baseProcess, name: `QuoteCalc ${name} @ ${machineName}`, layer_height: height };
  }
  for (const [file, profile] of Object.entries(outputs)) {
    await mkdir(join(outputDirectory, file, '..'), { recursive: true });
    await writeFile(join(outputDirectory, file), `${JSON.stringify(profile, null, 2)}\n`);
  }
  const provenance = {
    bundle_filename: basename(bundlePath), bundle_sha256: createHash('sha256').update(bytes).digest('hex'),
    printer: machineName, nozzle_diameter: machine.nozzle_diameter,
    source_process: processName, source_process_layer_height: baseProcess.layer_height,
    source_filament: filamentName, preset_version: machine.version,
    inherited_settings_source: 'OrcaSlicer installed vendor profiles (Creality)',
    metadata_changes: 'CLI requires a preset type and lowercase from=system for resolved presets; exported origin metadata is normalized without changing print settings.',
    process_changes: 'All qualities use the chosen process. Only layer height changes: fine=0.12, standard=0.20, draft=0.28 mm. Infill is overridden by the API request.',
  };
  await writeFile(join(outputDirectory, 'provenance.json'), `${JSON.stringify(provenance, null, 2)}\n`);
  return provenance;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [bundlePath, vendorDirectory, processName = 'fineeee', filamentName = 'Creality Generic PLA- main'] = process.argv.slice(2);
  if (!bundlePath || !vendorDirectory) throw new Error('Usage: node scripts/import-presets.js <bundle.orca_printer> <Creality vendor profiles directory> [process name] [filament name]');
  console.log(await importBundle({ bundlePath, vendorDirectory, processName, filamentName, outputDirectory: resolve('presets') }));
}
