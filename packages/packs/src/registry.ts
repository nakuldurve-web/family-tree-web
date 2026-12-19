/**
 * Process-wide pack registry. Packs ship with the app and can be fetched by
 * version; for each id the registry keeps the highest version registered
 * (semver precedence), so registering the bundled pack never downgrades a
 * newer fetched one. Packs are stored by reference and are not validated
 * here: validate fetched JSON with validatePack/checkPack (or loadPack)
 * before registering it.
 */
import { variantCandidates } from '@ft/kinship';
import type { CulturePack, ResolvedVariant } from './types';
import { comparePackVersions } from './version';

const packs = new Map<string, CulturePack>();

export interface RegisterPackOptions {
  /** Register this pack even when the one registered has a higher (or the same) version. */
  replace?: boolean;
}

/**
 * Registers a pack and returns the pack now in effect for its id. A pack
 * replaces the registered one only when its version is higher; the same
 * version (or one that differs only in build metadata) leaves the first
 * object in place, and a lower one is ignored. A registered version that is
 * not a semantic version gives way to any new registration; a new one that is
 * not does not replace a semantic version. `{ replace: true }` always
 * registers the given pack (e.g. to roll back a bad fetched version).
 */
export function registerPack(pack: CulturePack, opts: RegisterPackOptions = {}): CulturePack {
  if (typeof pack !== 'object' || pack === null || typeof pack.id !== 'string' || pack.id === '' || typeof pack.version !== 'string') {
    throw new TypeError('@ft/packs: registerPack needs a pack with a string id and version');
  }
  const existing = packs.get(pack.id);
  if (existing && opts.replace !== true && !replaces(pack.version, existing.version)) return existing;
  packs.set(pack.id, pack);
  return pack;
}

/** Whether a pack at version `next` should replace one at version `current` without { replace: true }. */
function replaces(next: string, current: unknown): boolean {
  if (typeof current !== 'string' || comparePackVersions(current, current) === null) return next !== current;
  const order = comparePackVersions(next, current);
  return order !== null && order > 0;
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
