export class SliceCache {
  constructor({ ttlMs = 3600000, maxEntries = 100, now = Date.now } = {}) {
    this.ttlMs = ttlMs; this.maxEntries = maxEntries; this.now = now; this.entries = new Map();
  }
  get(key) {
    const item = this.entries.get(key);
    if (!item) return undefined;
    if (item.expires <= this.now()) { this.entries.delete(key); return undefined; }
    this.entries.delete(key); this.entries.set(key, item);
    return item.value;
  }
  set(key, value) {
    this.entries.delete(key);
    this.entries.set(key, { value, expires: this.now() + this.ttlMs });
    while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value);
  }
}
