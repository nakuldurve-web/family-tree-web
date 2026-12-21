import { describe, expect, it } from 'vitest';
import { chipTextWidth, roundedPath } from '../src/tree/TreeView';

describe('rounded connectors', () => {
  it('keeps straight lines and endpoints as they are', () => {
    expect(roundedPath([], 12)).toBe('');
    expect(roundedPath([{ x: 0, y: 0 }, { x: 0, y: 50 }], 12)).toBe('M0,0L0,50');
  });
  it('rounds an elbow, shrinking the radius on short segments', () => {
    expect(roundedPath([{ x: 0, y: 0 }, { x: 0, y: 40 }, { x: 100, y: 40 }], 12)).toBe('M0,0L0,28Q0,40 12,40L100,40');
    expect(roundedPath([{ x: 0, y: 0 }, { x: 0, y: 10 }, { x: 100, y: 10 }], 12)).toBe('M0,0L0,5Q0,10 5,10L100,10');
  });
});

describe('chip text width', () => {
  it('gives Devanagari vowel signs little or no width of their own', () => {
    expect(chipTextWidth('आई')).toBeLessThan(chipTextWidth('आजी') + 1);
    expect(chipTextWidth('धाकटी बहीण')).toBeGreaterThan(chipTextWidth('आई'));
    expect(chipTextWidth('')).toBe(0);
  });
});
