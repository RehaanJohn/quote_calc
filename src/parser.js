import AdmZip from 'adm-zip';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { readFile } from 'node:fs/promises';
import { ApiError } from './errors.js';
const fail = () => { throw new ApiError(502, 'INVALID_SLICE_OUTPUT', 'Slicer output does not contain valid time and material estimates.'); };
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
export function parseDuration(value) {
  const text = String(value ?? '').trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text);
  const tokens = [...text.matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/g)];
  if (!tokens.length || text.replace(/(\d+(?:\.\d+)?)\s*([dhms])/g, '').trim()) return NaN;
  const multipliers = { d: 86400, h: 3600, m: 60, s: 1 };
  return tokens.reduce((total, token) => total + Number(token[1]) * multipliers[token[2]], 0);
}
function checked(print_time_seconds, filament_grams) {
  if (![print_time_seconds, filament_grams].every(v => Number.isFinite(v) && v > 0)) fail();
  return { print_time_seconds, filament_grams };
}
export function parseGcode(text) {
  const time = text.match(/^;\s*estimated printing time(?:\s*\(normal mode\))?\s*=\s*(.+)$/im);
  const grams = text.match(/^;\s*(?:total )?filament used \[g\]\s*=\s*(.+)$/im);
  const amounts = grams?.[1].trim().split(/[,;]/).map(value => Number(value.trim()));
  if (!time || !amounts?.length || amounts.some(v => !Number.isFinite(v) || v < 0)) fail();
  return checked(parseDuration(time[1]), amounts.reduce((a, b) => a + b, 0));
}
export function parseSliceInfo(xml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) fail();
  const parsed = new XMLParser({ ignoreAttributes: false, processEntities: false }).parse(xml);
  const plates = list(parsed.config?.plate ?? parsed.plate);
  if (!plates.length) fail();
  return plates.reduce((total, plate) => {
    const metadata = Object.fromEntries(list(plate.metadata).map(item => [item['@_key'], item['@_value']]));
    const prediction = metadata.prediction ?? plate.prediction;
    const filaments = list(plate.filament);
    const amounts = filaments.map(item => Number(item['@_used_g']));
    if (amounts.some(value => !Number.isFinite(value) || value < 0)) fail();
    const grams = amounts.length ? amounts.reduce((sum, value) => sum + value, 0) : Number(metadata.weight ?? plate.weight);
    const metrics = checked(parseDuration(prediction), grams);
    return { print_time_seconds: total.print_time_seconds + metrics.print_time_seconds, filament_grams: total.filament_grams + metrics.filament_grams };
  }, { print_time_seconds: 0, filament_grams: 0 });
}
export async function parseOutput(path) {
  if (path.endsWith('.gcode')) return parseGcode(await readFile(path, 'utf8'));
  const zip = new AdmZip(path);
  const info = zip.getEntry('Metadata/slice_info.config');
  if (info && info.header.size <= 2 * 1024 * 1024) {
    try { return parseSliceInfo(info.getData().toString('utf8')); } catch (error) { if (!(error instanceof ApiError)) throw error; }
  }
  const entries = zip.getEntries().filter(entry => /^Metadata\/plate_\d+\.gcode$/.test(entry.entryName));
  if (!entries.length || entries.some(entry => entry.header.size > 200 * 1024 * 1024)) fail();
  return entries.reduce((total, entry) => {
    const metrics = parseGcode(entry.getData().toString('utf8'));
    return { print_time_seconds: total.print_time_seconds + metrics.print_time_seconds, filament_grams: total.filament_grams + metrics.filament_grams };
  }, { print_time_seconds: 0, filament_grams: 0 });
}
