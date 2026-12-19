/**
 * Semantic versions of pack data (semver.org 2.0.0). One pattern for both the
 * schema and the registry, so every version validatePack accepts can be
 * ordered by comparePackVersions.
 */

/** semver.org's pattern: no leading zeros in numbers, no empty identifiers. Groups: major, minor, patch, pre-release. */
export const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const NUMERIC = /^\d+$/;

/** BigInt: semver puts no bound on numeric identifiers, and Number would round long ones together. */
function cmpInt(x: string, y: string): number {
  const d = BigInt(x) - BigInt(y);
  return d < 0n ? -1 : d > 0n ? 1 : 0;
}

/**
 * Semantic-version precedence (semver.org §11): negative when `a` is older
 * than `b`, positive when newer, 0 when they rank equal (build metadata is
 * ignored). A pre-release ranks below its release (1.0.0-rc.1 < 1.0.0); its
 * identifiers compare numerically when numeric, numeric below alphanumeric,
 * and a longer list above a shorter one it starts with. null when either is
 * not a semantic version.
 */
export function comparePackVersions(a: string, b: string): number | null {
  const ma = typeof a === 'string' ? SEMVER_RE.exec(a) : null;
  const mb = typeof b === 'string' ? SEMVER_RE.exec(b) : null;
  if (!ma || !mb) return null;
  for (let i = 1; i <= 3; i++) {
    const d = cmpInt(ma[i] as string, mb[i] as string);
    if (d !== 0) return d;
  }
  const pa = ma[4];
  const pb = mb[4];
  if (pa === undefined || pb === undefined) return pa === pb ? 0 : pa === undefined ? 1 : -1;
  const xa = pa.split('.');
  const xb = pb.split('.');
  for (let i = 0; i < Math.min(xa.length, xb.length); i++) {
    const ia = xa[i] as string;
    const ib = xb[i] as string;
    if (ia === ib) continue;
    const na = NUMERIC.test(ia);
    const nb = NUMERIC.test(ib);
    if (na && nb) return cmpInt(ia, ib);
    if (na !== nb) return na ? -1 : 1;
    return ia < ib ? -1 : 1;
  }
  return Math.sign(xa.length - xb.length);
}
