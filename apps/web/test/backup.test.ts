import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { emptyTree, type TreeState } from '@ft/core';
import { exportJson } from '@ft/import-export/portable';
import { backupFileName, backupPhotos, mediaFileName, openBackup, storedMedia, TREE_FILE } from '../src/backup/format';
import { crc32, readZip, writeZip, ZipError } from '../src/backup/zip';
import { parseImportFile, readLegacyPhotos } from '../src/import/parse';

const NOW = Date.UTC(2026, 11, 1);
const text = (s: string) => new Blob([s]);

function family(): TreeState {
  const s = emptyTree({ name: 'Kulkarni family', packs: ['india'], defaultVariant: 'india/mr' }, 'u-old', NOW, 'Asha');
  s.persons.p1 = { id: 'p1', sex: 'female', living: 'living', createdBy: 'u-old', createdAt: NOW };
  s.names.n1 = { id: 'n1', personId: 'p1', kind: 'birth', script: 'Latn', parts: [{ type: 'given', value: 'Asha' }], primary: true };
  const photo = { kind: 'photo' as const, mime: 'image/jpeg', bytes: 5, personIds: ['p1'], uploadedBy: 'u-old', createdAt: NOW };
  s.media.m1 = { ...photo, id: 'm1', storageKey: 'trees/t/media/m1', caption: 'At the fair', profileFor: ['p1'] };
  s.media.m2 = { ...photo, id: 'm2', storageKey: 'trees/t/media/m2' };
  s.media.gone = { ...photo, id: 'gone', storageKey: 'trees/t/media/gone', deletedAt: NOW };
  s.media.old = { ...photo, id: 'old', storageKey: 'external:https://photos.example.com/a.jpg' };
  s.termOverrides.t1 = { id: 't1', scope: 'family', path: 'F.eB', variant: 'india/mr', term: 'मोठे काका' };
  s.termOverrides.t2 = { id: 't2', scope: { userId: 'u-new' }, path: 'F.yB', variant: 'india/mr', term: 'काका' };
  s.termOverrides.t3 = { id: 't3', scope: { userId: 'u-other' }, path: 'F.Z', variant: 'india/mr', term: 'आत्या' };
  return s;
}
/** As someone packs a backup again: inside a folder, with the Mac's extras. */
const zipOf = (s: TreeState, root = '') =>
  writeZip([
    { name: `${root}${TREE_FILE}`, data: text(exportJson(s, NOW)) },
    { name: `${root}${mediaFileName(s.media.m1!, 'Asha / Kulkarni')}`, data: text('photo') },
    { name: `__MACOSX/${root}photos/._m2.jpg`, data: text('junk') },
  ]);

describe('zip', () => {
  it('writes files that come back the same, names in any script', async () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    const zip = await writeZip([
      { name: 'photos/आशा कुलकर्णी 1.jpg', data: text('one') },
      { name: 'empty.txt', data: text('') },
    ]);
    const back = await readZip(zip);
    expect(back.map((e) => [e.name, e.size])).toEqual([['photos/आशा कुलकर्णी 1.jpg', 3], ['empty.txt', 0]]);
    expect(await (await back[0]!.read('image/jpeg')).text()).toBe('one');
    expect((await back[0]!.read('image/jpeg')).type).toBe('image/jpeg');
  });

  it('reads compressed files from other programs', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Fictional').addRow(['a']);
    const entries = await readZip(new Blob([(await wb.xlsx.writeBuffer()) as ArrayBuffer]));
    const book = entries.find((e) => e.name === 'xl/workbook.xml');
    expect(await (await book!.read()).text()).toContain('Fictional');
  });

  it('refuses what is not a zip, is cut short or was changed', async () => {
    const zip = await writeZip([{ name: 'a.txt', data: text('hello') }]);
    await expect(readZip(text('hello'))).rejects.toThrow(ZipError);
    await expect(readZip(zip.slice(0, zip.size - 30))).rejects.toThrow(ZipError);
    const bytes = new Uint8Array(await zip.arrayBuffer());
    bytes[36] = 0x48; // inside "hello"
    const [entry] = await readZip(new Blob([bytes]));
    await expect(entry!.read()).rejects.toThrow(ZipError);
  });
});

describe('backup', () => {
  it('names files for people and finds them by id', async () => {
    const s = family();
    expect(storedMedia(s).map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(mediaFileName(s.media.m1!, ' Asha:  Kulkarni/ ')).toBe('photos/Asha Kulkarni m1.jpg');
    expect(mediaFileName(s.media.m1!, '')).toBe('photos/m1.jpg');
    expect(backupFileName('A/B family', new Date(2026, 0, 5))).toBe('A B family backup 2026-01-05.zip');
    for (const root of ['', 'Kulkarni backup/']) {
      const { files } = await openBackup(await readZip(await zipOf(s, root)));
      expect([...files.keys()]).toEqual(['m1']);
      const [p] = backupPhotos(s, files);
      expect(p?.media.caption).toBe('At the fair');
      expect(await (await p!.load()).text()).toBe('photo');
    }
  });

  it('imports with its photos and family words; says what is missing', async () => {
    const ctx = { owner: 'u-new', now: NOW, treeName: 'New' };
    const parsed = await parseImportFile({ name: 'x.zip', data: await zipOf(family()) }, ctx);
    expect(parsed).toMatchObject({ source: 'ft-json', counts: { persons: 1 }, skipped: { media: 1, termOverrides: 1 } });
    expect(parsed.backup.map((p) => p.media.id)).toEqual(['m1']);
    expect(parsed.terms.map((o) => o.id)).toEqual(['t1', 't2']);
    expect((await readLegacyPhotos({ name: 'x.zip', data: await zipOf(family()) }, ctx)).backup).toHaveLength(1);
    const alone = await parseImportFile({ name: 'tree.json', data: text(exportJson(family(), NOW)) }, ctx);
    expect(alone).toMatchObject({ skipped: { media: 2 }, backup: [] });
  });

  it('explains a zip that is something else, or damaged', async () => {
    const ctx = { owner: 'u-new', now: NOW, treeName: 'New' };
    await expect(parseImportFile({ name: 'x.zip', data: await writeZip([{ name: 'a.txt', data: text('hi') }]) }, ctx)).rejects.toMatchObject({ code: 'unreadable', message: expect.stringContaining('not a backup') });
    const zip = await zipOf(family());
    await expect(parseImportFile({ name: 'x.zip', data: zip.slice(0, zip.size - 40) }, ctx)).rejects.toMatchObject({ code: 'damaged-zip' });
  });
});
