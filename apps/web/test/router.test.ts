import { describe, expect, it } from 'vitest';
import { parseRoute, routePath, safeNext } from '../src/router';

const CODE = 'abcdefghijklmnopqrstuvwx';

describe('parseRoute', () => {
  it('parses the app routes', () => {
    expect(parseRoute('/')).toEqual({ name: 'home' });
    expect(parseRoute('/signin')).toEqual({ name: 'signin', next: '/' });
    expect(parseRoute('/signin', '?next=%2Ft%2Ftree-1')).toEqual({ name: 'signin', next: '/t/tree-1' });
    expect(parseRoute('/t/tree-1')).toEqual({ name: 'tree', treeId: 'tree-1' });
    expect(parseRoute('/t/tree-1/')).toEqual({ name: 'tree', treeId: 'tree-1' });
    expect(parseRoute('/t/tree-1/p/person_2')).toEqual({ name: 'tree', treeId: 'tree-1', personId: 'person_2' });
    expect(parseRoute(`/join/${CODE}`)).toEqual({ name: 'join', code: CODE });
    expect(parseRoute('/help')).toEqual({ name: 'help' });
    expect(parseRoute('/help/more')).toEqual({ name: 'not-found' });
  });

  it('reads the invite and sign-in error links the server sends', () => {
    expect(parseRoute('/', `?invite=${CODE}`)).toEqual({ name: 'join', code: CODE });
    expect(parseRoute('/', '?signin-error=cancelled')).toEqual({ name: 'home', signinError: 'cancelled' });
    expect(parseRoute('/', '?signin-error=weird')).toEqual({ name: 'home', signinError: 'unknown' });
    expect(parseRoute('/', '?invite=x')).toEqual({ name: 'home' });
    expect(parseRoute('/', '?used-invite=x')).toEqual({ name: 'home' });
  });

  it('refuses malformed ids and unknown paths', () => {
    expect(parseRoute('/t/bad%20id')).toEqual({ name: 'not-found' });
    expect(parseRoute('/t/__proto__')).toEqual({ name: 'not-found' });
    expect(parseRoute('/t/a/x/b')).toEqual({ name: 'not-found' });
    expect(parseRoute('/join/short')).toEqual({ name: 'not-found' });
    expect(parseRoute('/t/%E0%A4')).toEqual({ name: 'not-found' });
    expect(parseRoute('/elsewhere')).toEqual({ name: 'not-found' });
  });

  it('builds paths that parse back', () => {
    for (const r of [
      { name: 'home' as const },
      { name: 'home' as const, usedInvite: CODE },
      { name: 'tree' as const, treeId: 't1' },
      { name: 'tree' as const, treeId: 't1', personId: 'p1' },
      { name: 'join' as const, code: CODE },
      { name: 'help' as const },
      { name: 'signin' as const, next: '/t/t1' },
    ]) {
      const path = routePath(r);
      const q = path.indexOf('?');
      expect(parseRoute(q < 0 ? path : path.slice(0, q), q < 0 ? '' : path.slice(q))).toEqual(r);
    }
  });
});

describe('safeNext', () => {
  it('keeps same-origin app paths only', () => {
    expect(safeNext('/t/tree-1')).toBe('/t/tree-1');
    expect(safeNext(`/join/${CODE}`)).toBe(`/join/${CODE}`);
    expect(safeNext(`/?invite=${CODE}`)).toBe(`/?invite=${CODE}`);
    for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)', '/signin', '/nowhere', '', null, undefined, '/t/x\n']) {
      expect(safeNext(bad as string)).toBe('/');
    }
  });
});
