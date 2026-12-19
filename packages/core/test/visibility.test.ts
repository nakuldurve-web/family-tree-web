/** createVisibility: one viewer's visibility answers for one state, built once. */
import { describe, expect, it } from 'vitest';
import { FIELD_GROUPS, audienceFor, canSee, createVisibility, visibleGroups, type OpBody, type TreeState } from '../src/index';
import { TODAY, apply, base, event, gdate, link, person, put, withMember } from './helpers';

const N = 3_000;

/** N people in a chain of generations, every one with a birth event (minors, adults, deceased), some with overrides. */
function bigTree(): TreeState {
  const ops: OpBody[] = [];
  for (let i = 0; i < N; i++) {
    const id = `p${i}`;
    const privacy = i % 7 === 0 ? { dates: 'admins' as const } : i % 11 === 0 ? { names: { only: ['p1'] } } : undefined;
    ops.push(put('person', person(id, { living: i % 5 === 0 ? 'deceased' : 'unknown', ...(privacy ? { privacy } : {}) })));
    ops.push(put('event', event(`e${i}`, id, 'birth', gdate(1900 + (i % 125), 1 + (i % 12), 1 + (i % 28)))));
    if (i > 1) ops.push(put('parentLink', link(`l${i}`, id, `p${Math.floor(i / 2)}`)));
  }
  let s = apply(base(), { type: 'batch', ops });
  s = withMember(s, 'u-ed', 'editor');
  s = withMember(s, 'u-con', 'contributor', 'p1');
  s = withMember(s, 'u-v', 'viewer');
  return apply(s, { type: 'entity.delete', entity: 'person', id: 'p2999' });
}

describe('createVisibility', () => {
  const s = bigTree();

  it(`answers canSee for ${N} people well under 500 ms`, () => {
    for (const viewer of ['u-con', 'u-v', 'u-ed']) {
      const t0 = performance.now();
      const vis = createVisibility(s, viewer, TODAY);
      let seen = 0;
      for (let i = 0; i < N; i++) if (vis.canSee(`p${i}`, 'dates')) seen++;
      const ms = performance.now() - t0;
      expect(seen).toBeGreaterThan(0);
      expect(ms, `${viewer}: ${ms.toFixed(1)} ms`).toBeLessThan(250);
      if (process.env.VIS_TIMING) console.log(viewer, ms.toFixed(1));
    }
  });

  it('agrees with canSee, audienceFor and visibleGroups', () => {
    for (const viewer of ['u-owner', 'u-ed', 'u-con', 'u-v', 'u-nobody']) {
      const vis = createVisibility(s, viewer, TODAY);
      for (const i of [0, 1, 2, 3, 7, 11, 14, 22, 500, 1234, 2998, 2999]) {
        const pid = `p${i}`;
        expect(vis.visibleGroups(pid), `${viewer} ${pid}`).toEqual(visibleGroups(s, viewer, pid, TODAY));
        for (const g of FIELD_GROUPS) {
          expect(vis.canSee(pid, g)).toBe(canSee(s, viewer, pid, g, TODAY));
          expect(vis.audienceFor(pid, g)).toBe(audienceFor(s, pid, g, TODAY));
        }
      }
      expect(vis.canSee('ghost', 'names')).toBe(false);
    }
    // Deleted people: editors and above only.
    expect(createVisibility(s, 'u-ed', TODAY).canSee('p2999', 'names')).toBe(true);
    expect(createVisibility(s, 'u-v', TODAY).canSee('p2999', 'names')).toBe(false);
    // Overrides: p7's dates are admins-only; p11's names are for p1 (claimed by u-con) only.
    expect(createVisibility(s, 'u-v', TODAY).canSee('p7', 'dates')).toBe(false);
    expect(createVisibility(s, 'u-v', TODAY).canSee('p11', 'names')).toBe(false);
    expect(createVisibility(s, 'u-con', TODAY).canSee('p11', 'names')).toBe(true);
  });
});
