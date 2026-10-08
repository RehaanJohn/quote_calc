import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseOutput } from './parser.js';
import { ApiError } from './errors.js';
export function buildArgs(input, output, presets, options) {
  return [input, '--load-settings', `${presets.machine};${presets.process}`, '--load-filaments', presets.filament,
    '--sparse-infill-density', `${options.infill}%`, '--layer-height', options.layer_height.replace('mm', ''),
    '--arrange', '1', '--slice', '0', '--outputdir', output, '--export-3mf', 'result.3mf'];
}
export function runCommand(command, args, { timeoutMs, cwd }) {
  return new Promise((resolve, reject) => {
    // Process groups let a timeout kill xvfb and its slicer descendants together.
    const child = spawn(command, args, { cwd, shell: false, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    let timedOut = false;
    let outputBytes = 0;
    let oversized = false;
    const kill = () => {
      try { if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch { /* Already exited. */ }
    };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
      outputBytes += chunk.length;
      if (outputBytes > 4 * 1024 * 1024) { oversized = true; kill(); }
    });
    child.once('error', () => { clearTimeout(timer); reject(new ApiError(503, 'SLICER_UNAVAILABLE', 'OrcaSlicer or its display wrapper could not be started.')); });
    child.once('close', code => {
      clearTimeout(timer);
      if (timedOut) reject(new ApiError(504, 'SLICE_TIMEOUT', 'Slicing exceeded the configured time limit.'));
      else if (oversized || code !== 0) reject(new ApiError(422, 'SLICE_FAILED', 'OrcaSlicer could not slice this model with the configured presets.'));
      else resolve();
    });
  });
}
export function createSlicer(config) {
  return async (buffer, presets, options) => {
    const work = await mkdtemp(join(tmpdir(), 'quote-calc-'));
    try {
      const input = join(work, 'model.stl');
      const output = join(work, 'output');
      await mkdir(output);
      await writeFile(input, buffer);
      const snapshotPaths = ['machine.json', 'process.json', 'filament.json'].map(name => join(work, name));
      await Promise.all(snapshotPaths.map((path, i) => writeFile(path, presets.contents[i])));
      const args = buildArgs(input, output, { machine: snapshotPaths[0], process: snapshotPaths[1], filament: snapshotPaths[2] }, options);
      const command = config.useXvfb ? 'xvfb-run' : config.orcaBin;
      await runCommand(command, config.useXvfb ? ['-a', config.orcaBin, ...args] : args, { timeoutMs: config.timeoutMs, cwd: work });
      return await parseOutput(join(output, 'result.3mf'));
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(502, 'INVALID_SLICE_OUTPUT', 'OrcaSlicer did not produce readable slicing estimates.');
    } finally { await rm(work, { recursive: true, force: true }); }
  };
}
