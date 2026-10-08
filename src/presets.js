import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { ApiError } from './errors.js';
export async function loadPresets(manifestPath, layer) {
  try {
    const raw = await readFile(manifestPath);
    const manifest = JSON.parse(raw);
    const paths = [manifest.machine, manifest.process?.[layer], manifest.filament].map(path => {
      if (typeof path !== 'string' || !path) throw new Error('Missing preset path.');
      return resolve(dirname(manifestPath), path);
    });
    const contents = await Promise.all(paths.map(path => readFile(path)));
    contents.forEach(content => {
      const preset = JSON.parse(content);
      if (!preset || typeof preset !== 'object' || Array.isArray(preset) || Object.keys(preset).length === 0) throw new Error('Empty preset.');
      // Require flattened files so cache identity includes all effective settings.
      if (preset.inherits) throw new Error('Export resolved presets without inherits.');
    });
    const hash = createHash('sha256').update(raw);
    contents.forEach(content => hash.update(content));
    return { machine: paths[0], process: paths[1], filament: paths[2], contents, fingerprint: hash.digest('hex') };
  } catch {
    throw new ApiError(503, 'PRESETS_NOT_CONFIGURED', 'Install resolved machine, process, and PLA filament presets before slicing.');
  }
}
