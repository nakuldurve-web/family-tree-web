import { describe, expect, it } from 'vitest';
import { sortByBirthOrder, type SiblingKey } from '../src';

const k = (id: string, rank?: number, birth?: number): SiblingKey => ({ id, rank, birth });
const order = (...xs: SiblingKey[]): string => sortByBirthOrder(xs, (x) => x).map((x) => x.id).join('');

describe('sortByBirthOrder', () => {
  it('keeps the family order, whatever the birth dates say', () => {
    expect(order(k('a', 3, 1900), k('b', 1, 1910), k('c', 2))).toBe('bca');
  });
  it('places a child without a rank by birth date among the ranked, else last', () => {
    expect(order(k('x', undefined, 1905), k('a', 1, 1900), k('b', 2), k('c', 3, 1910))).toBe('abxc');
    expect(order(k('x', undefined, 1890), k('a', 1, 1900), k('b', 2))).toBe('xab');
    expect(order(k('x'), k('a', 1, 1900), k('b', 2))).toBe('abx');
  });
  it('falls back to birth date, then id, and does not depend on the input order', () => {
    const xs = [k('d'), k('c', undefined, 1950), k('b', undefined, 1940), k('a')];
    expect(order(...xs)).toBe('bcad');
    expect(order(...[...xs].reverse())).toBe('bcad');
  });
});
