import { readFile } from 'node:fs/promises';
import { LAYERS, FINISHES } from './options.js';
export async function loadPricing(path) {
  const policy = JSON.parse(await readFile(path, 'utf8'));
  const values = ['material_rate_per_gram', 'machine_rate_per_hour', 'prep_fee_per_unit', 'custom_color_fee', 'shipping_fee', 'free_shipping_above'].map(key => policy[key]);
  values.push(...LAYERS.map(key => policy.layer_multipliers?.[key]), ...FINISHES.map(key => policy.finish_fees?.[key]));
  if (typeof policy.version !== 'string' || values.some(v => !Number.isFinite(v) || v < 0) || LAYERS.some(key => policy.layer_multipliers[key] <= 0)) throw new Error('Invalid pricing policy.');
  return policy;
}
export function calculatePrice(metrics, options, policy) {
  const material_cost = metrics.filament_grams * policy.material_rate_per_gram;
  const machine_cost = metrics.print_time_seconds / 3600 * policy.machine_rate_per_hour;
  const prep_fee = policy.prep_fee_per_unit;
  const finish_fee = policy.finish_fees[options.finish];
  const color_fee = options.filament_color === 'special' ? policy.custom_color_fee : 0;
  const quality_multiplier = policy.layer_multipliers[options.layer_height];
  const before_quality = material_cost + machine_cost + prep_fee + finish_fee + color_fee;
  const unit_price = Math.round(before_quality * quality_multiplier);
  const subtotal = unit_price * options.quantity;
  const shipping = subtotal > policy.free_shipping_above ? 0 : policy.shipping_fee;
  const money = v => Math.round(v * 100) / 100;
  return { currency: 'INR', policy_version: policy.version, unit_price, subtotal, shipping, total: subtotal + shipping,
    breakdown: { material_cost: money(material_cost), machine_cost: money(machine_cost), prep_fee, finish_fee, color_fee,
      quality_multiplier, quality_adjustment: money(before_quality * (quality_multiplier - 1)), rounding_adjustment: money(unit_price - before_quality * quality_multiplier) } };
}
