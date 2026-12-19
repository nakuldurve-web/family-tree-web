import type { GeoLocation, GregorianDay } from './types';

/**
 * Insertion-ordered memo with a size cap. When full, the oldest entry is dropped,
 * which is enough for the access pattern here (scans move forward through time).
 */
export class BoundedCache<K, V> {
  private readonly map = new Map<K, V>();
  constructor(private readonly max: number) {}

  get(key: K): V | undefined {
    return this.map.get(key);
  }

  set(key: K, value: V): void {
    if (this.map.size >= this.max && !this.map.has(key)) {
      const oldest = this.map.keys().next();
      if (!oldest.done) this.map.delete(oldest.value);
    }
    this.map.set(key, value);
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}

export const dayKey = (d: GregorianDay): string => `${d.year}-${d.month}-${d.day}`;

export const locationKey = (loc: GeoLocation): string => `${loc.lat},${loc.lng},${loc.elevation ?? 0},${loc.tz}`;
