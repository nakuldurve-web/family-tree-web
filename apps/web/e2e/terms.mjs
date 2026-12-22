#!/usr/bin/env node
/**
 * End-to-end test of "What do I call them?": the wording of far relatives and correcting a
 * word. Run by hand against a local stack like e2e/import.mjs:
 *   TESTER_KEY=... pnpm --filter @ft/web e2e:terms
 * A fictional family is imported from a GEDCOM file written here. Checks: "grandfather's sister's
 * son" in English and Marathi; a correction for everyone shows on the card and in People, survives
 * a reload, can be undone and taken back; one for oneself. Phone screenshots go to SHOTS.
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const KEY = process.env.TESTER_KEY ?? 'local-tester-key-123';
const OWNER = process.env.OWNER_EMAIL ?? 'ravi@example.com';
const SHOTS = process.env.SHOTS ?? join(import.meta.dirname, 'screenshots', 'terms');
mkdirSync(SHOTS, { recursive: true });

const person = (id, name, sex) => [`0 @${id}@ INDI`, `1 NAME ${name} /Fictionalkar/`, `1 SEX ${sex}`];
const family = (id, husb, wife, ...kids) => [`0 @${id}@ FAM`, ...(husb ? [`1 HUSB @${husb}@`] : []), ...(wife ? [`1 WIFE @${wife}@`] : []), ...kids.map((k) => `1 CHIL @${k}@`)];
const GEDCOM = [
  ...['0 HEAD', '1 GEDC', '2 VERS 5.5.1', '1 CHAR UTF-8'],
  ...person('I1', 'Hari', 'M'), ...person('I2', 'Govind', 'M'), ...person('I3', 'Shanta', 'F'), ...person('I4', 'Madhav', 'M'), ...person('I5', 'Vinayak', 'M'), ...person('I6', 'Ravi', 'M'),
  ...family('F1', 'I1', null, 'I2', 'I3'), ...family('F2', null, 'I3', 'I4'), ...family('F3', 'I2', null, 'I5'), ...family('F4', 'I5', null, 'I6'),
  '0 TRLR', '',
].join('\n');

const problems = [];
function check(ok, what) {
  if (!ok) throw new Error(`check failed: ${what}`);
  console.log(`• ${what}`);
}

async function main() {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'en-IN' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !/status of 401|WebSocket/.test(m.text()) && problems.push(m.text()));
  const shot = (name) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
  try {
    await page.goto(BASE + '/');
    await page.getByLabel('Email address').fill(OWNER);
    const key = page.getByLabel('Tester key');
    if (await key.count()) await key.fill(KEY);
    await page.getByRole('button', { name: 'Send me a code' }).click();
    await page.getByTestId('test-code').waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Use this code' }).click();
    const name = page.getByLabel('Your name');
    const home = page.getByRole('heading', { name: 'Your family trees' });
    await name.or(home).first().waitFor({ timeout: 10_000 });
    if (await name.count()) {
      await name.fill('Ravi Fictionalkar');
      await page.getByRole('button', { name: 'Continue' }).click();
    }
    await home.waitFor();
    if (!(await page.getByLabel('Tree name').count())) await page.getByRole('button', { name: 'Create a family tree' }).click();
    await page.getByLabel('Tree name').fill('Fictionalkar words');
    await page.getByLabel('Kinship terms in').selectOption('india/mr');
    await page.locator('form').getByRole('button', { name: 'Create a family tree' }).click();
    await page.locator('.status-open').waitFor({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Import a family file' }).click();
    const dialog = page.locator('dialog[open]');
    await dialog.locator('input[type=file]').setInputFiles({ name: 'fictional.ged', mimeType: 'text/plain', buffer: Buffer.from(GEDCOM) });
    await dialog.getByRole('button', { name: 'Import 6 people' }).click();
    await dialog.getByRole('heading', { name: 'Your family is in the tree' }).waitFor({ timeout: 30_000 });
    await page.keyboard.press('Escape');

    const row = (given) => page.locator('.person-row', { hasText: given }).first();
    const panel = page.locator('.panel');
    const open = async (given) => {
      await page.getByRole('button', { name: 'People', exact: true }).click();
      await row(given).click();
      await panel.waitFor();
    };
    await open('Ravi');
    await panel.getByRole('button', { name: 'This is me' }).click();
    await panel.getByRole('button', { name: 'This is me' }).waitFor({ state: 'detached' });

    await open('Madhav');
    const box = panel.locator('.kin-box');
    const word = box.locator('.kin-relation .kin-term');
    await word.waitFor();
    const language = box.getByLabel('In', { exact: true });
    await language.selectOption('india/en-IN');
    check((await word.innerText()) === "grandfather's sister's son", 'English says "grandfather\'s sister\'s son"');
    await language.selectOption('india/mr');
    const suggested = await word.innerText();
    check((await box.innerText()).includes('आजोबांच्या बहिणीचा मुलगा') && !(await box.innerText()).includes('वडिलांच्या वडिलां'), 'Marathi says आजोबांच्या बहिणीचा मुलगा');
    await shot('01-suggested');

    const edit = box.getByRole('button', { name: /^(Correct this word|Add your family’s word)$/ });
    await edit.click();
    await box.getByLabel('What you say in Marathi').fill('आतेकाका');
    check(await box.getByLabel('Everyone in this tree').isChecked(), 'a correction is for the whole tree unless changed');
    await shot('02-correct');
    await box.getByRole('button', { name: 'Save' }).click();
    await box.getByText('Your family’s word.').waitFor();
    check((await word.innerText()) === 'आतेकाका' && (await box.innerText()).includes(suggested), 'the family’s word is used, and the suggestion is still named');
    await shot('03-corrected');
    await page.getByRole('button', { name: 'Undo' }).last().click();
    await box.getByText('Your family’s word.').waitFor({ state: 'detached' });
    check((await word.innerText()) === suggested, 'undo brings the suggestion back');

    await edit.click();
    await box.getByLabel('What you say in Marathi').fill('आतेकाका');
    await box.getByRole('button', { name: 'Save' }).click();
    await box.getByText('Your family’s word.').waitFor();
    await page.waitForTimeout(500);
    await page.reload();
    await page.locator('.status-open').waitFor({ timeout: 15_000 });
    await page.getByRole('button', { name: 'People', exact: true }).click();
    check((await row('Madhav').innerText()).includes('आतेकाका'), 'People shows it too, after a reload');
    await row('Madhav').click();

    await edit.click();
    await box.getByLabel('What you say in Marathi').fill('मधुकाका');
    await box.getByLabel('Only me').check();
    await box.getByRole('button', { name: 'Save' }).click();
    await box.getByText('Your own word.').waitFor();
    check((await word.innerText()) === 'मधुकाका', 'one’s own word goes first');
    const back = box.getByRole('button', { name: 'Use the suggested word' });
    await back.click();
    await box.getByText('Your family’s word.').waitFor();
    await back.click();
    await back.waitFor({ state: 'detached' });
    check((await word.innerText()) === suggested, 'corrections can be taken back');

    // The second answer: what I call this one person.
    const own = box.locator('.kin-own');
    await own.getByRole('button', { name: 'Add my own word' }).click();
    await own.getByLabel(/^What you call Madhav/).fill('मधुदादा');
    await shot('04-own-word-form');
    await own.getByRole('button', { name: 'Save' }).click();
    await own.locator('.kin-term').waitFor();
    check((await own.locator('.kin-term').innerText()) === 'मधुदादा' && (await word.innerText()) === suggested, 'both answers are shown: the relationship’s word and my own');
    await shot('05-two-answers');
    await page.waitForFunction(() => !document.querySelector('.status-pending'), null, { timeout: 10_000 });
    await page.reload();
    await page.locator('.status-open').waitFor({ timeout: 15_000 });
    await page.getByRole('button', { name: 'People', exact: true }).click();
    const rows = await page.locator('.person-row').allInnerTexts();
    check(rows.filter((r) => r.includes('मधुदादा')).length === 1 && (await row('Madhav').innerText()).includes('मधुदादा'), 'my word is under that one person only, after a reload');
    await row('Madhav').click();
    await own.getByRole('button', { name: 'Remove my word' }).click();
    await own.locator('.kin-term').waitFor({ state: 'detached' });
    check((await word.innerText()) === suggested, 'my word can be removed; the relationship’s stays');
  } catch (err) {
    await page.screenshot({ path: join(SHOTS, 'failure.png') }).catch(() => {});
    throw err;
  } finally {
    await browser.close();
  }
  if (problems.length) {
    console.log(`\nBrowser errors:\n  ${problems.join('\n  ')}`);
    process.exitCode = 1;
  } else console.log(`\nOK. Screenshots in ${SHOTS}`);
}

main().catch((err) => {
  console.error(err);
  if (problems.length) console.error(problems.join('\n'));
  process.exit(1);
});
