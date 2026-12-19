/**
 * Process-wide pack registry. Packs ship with the app and can be fetched by
 * version; whichever version was registered last for an id is the one used.
 * Packs are stored by reference and are not validated here: validate fetched
 * JSON with validatePack/checkPack (or loadPack) before registering it.
 */
import { variantCandidates } from '@ft/kinship';
import type { CulturePack, ResolvedVariant } from './types';

const packs = new Map<string, CulturePack>();

/** Registers a pack. The same id and version again is a no-op; a different version replaces the old one. */
export function registerPack(pack: CulturePack): void {
  if (typeof pack !== 'object' || pack === null || typeof pack.id !== 'string' || pack.id === '' || typeof pack.version !== 'string') {
    throw new TypeError('@ft/packs: registerPack needs a pack with a string id and version');
  }
  const existing = packs.get(pack.id);
  if (existing && existing.version === pack.version) return;
  packs.set(pack.id, pack);
}

export function getPack(id: string): CulturePack | undefined {
  return packs.get(id);
}

/** Registered packs, sorted by id. */
export function listPacks(): CulturePack[] {
  return [...packs.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Removes a pack; returns whether it was registered. */
export function unregisterPack(id: string): boolean {
  return packs.delete(id);
}

/** Empties the registry (tests, hot reload). */
export function clearPacks(): void {
  packs.clear();
}

/**
 * Pack plus variant with variant-level overrides applied, for a given pack
 * (registered or not). `variantId` undefined means the pack's default.
 * A locale-like id that is not a variant falls back to shorter language tags
 * ("mr-IN" → "mr"). Throws when nothing matches.
 */
export function resolvePackVariant(pack: CulturePack, variantId?: string): ResolvedVariant {
  if (variantId?.includes('/')) {
    // variantCandidates strips any "<pack>/" prefix, so check it names this pack before it is dropped.
    const prefix = `${pack.id}/`;
    if (!variantId.startsWith(prefix)) throw new Error(`@ft/packs: "${variantId}" names another pack, not "${pack.id}"`);
    variantId = variantId.slice(prefix.length);
  }
  const wanted = variantId ?? pack.defaultVariant;
  for (const candidate of variantId === undefined ? [wanted] : variantCandidates(wanted)) {
    const variant = pack.variants.find((v) => v.id === candidate);
    if (variant) return { pack, variant, fullId: `${pack.id}/${variant.id}`, names: variant.names ?? pack.names };
  }
  const known = pack.variants.map((v) => v.id).join(', ') || 'none';
  throw new Error(
    variantId === undefined
      ? `@ft/packs: pack "${pack.id}" has no default variant "${wanted}" (variants: ${known})`
      : `@ft/packs: pack "${pack.id}" has no variant "${variantId}" (variants: ${known})`,
  );
}

/** Resolve "<pack>/<variant>" (or "<pack>" for its default variant) against the registry. Throws if unknown. */
export function resolveVariant(fullId: string): ResolvedVariant {
  if (typeof fullId !== 'string' || fullId === '') throw new Error('@ft/packs: resolveVariant needs "<pack>" or "<pack>/<variant>"');
  const slash = fullId.indexOf('/');
  const packId = slash >= 0 ? fullId.slice(0, slash) : fullId;
  const variantId = slash >= 0 ? fullId.slice(slash + 1) : undefined;
  if (variantId === '') throw new Error(`@ft/packs: "${fullId}" has an empty variant; use "${packId}" for the default variant`);
  if (variantId?.includes('/')) throw new Error(`@ft/packs: "${fullId}" is not "<pack>/<variant>"`);
  const pack = packs.get(packId);
  if (!pack) throw new Error(`@ft/packs: unknown pack "${packId}"`);
  return resolvePackVariant(pack, variantId);
}
