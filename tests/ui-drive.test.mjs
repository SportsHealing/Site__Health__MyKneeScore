// The Drive panel in a real browser (Playwright), with drive-store.mjs and gis.mjs replaced by in-page fakes, so the
// flows can fail on purpose: no Google, no network, fictional answers only. Skips where Playwright is not installed
// (the deploy's test step); tools/check.sh's container and an agent's session have it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';

const require = createRequire(import.meta.url);
let chromium = null;
try { ({ chromium } = require('playwright')); } catch { try { ({ chromium } = require('/opt/node-tools/node_modules/playwright')); } catch { /* not installed */ } }
const ROOT = new URL('../site/', import.meta.url).pathname;
const ORIGIN = 'https://test.mykneescore.com';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json' };

// fail: { grant: n, save: n } makes the first n calls of each fail.
const fakeStore = (fail) => `
const fail = ${JSON.stringify(fail)}; const calls = { signIn: 0, grant: 0, save: 0, signOut: 0 }; const saved = ${JSON.stringify(fail.seed || [])};
window.__drive = { calls, saved };
const err = (code) => Object.assign(new Error(code), { code });
export function createDriveStore() {
  return {
    signIn: () => { calls.signIn++; return Promise.resolve({ name: 'Fictional Tester', email: 'fictional@example.com' }); },
    resume: () => new Promise((ok) => setTimeout(() => ok(fail.resumed ? { name: 'Fictional Tester', email: 'fictional@example.com' } : null), fail.resumeDelay || 0)),
    get driveGranted() { return Boolean(fail.resumed); },
    signOut: () => { calls.signOut++; return Promise.resolve(); },
    grantDrive: () => { calls.grant++; return calls.grant <= (fail.grant || 0) ? Promise.reject(err('drive_declined')) : Promise.resolve({ exists: false }); },
    save: (item) => { calls.save++; if (calls.save <= (fail.save || 0)) return Promise.reject(err('request')); saved.push(item); return Promise.resolve({ created: true }); },
    history: async () => {
      calls.history = (calls.history || 0) + 1;
      // fail.net: the read makes one request to Google first, slowed or failed by the test's route (mks-activity.mjs).
      if (fail.net) { try { await fetch('https://sheets.googleapis.com/v4/spreadsheets/fictional0000000000000000/values/data?valueRenderOption=UNFORMATTED_VALUE'); } catch { throw err('request'); } }
      if (calls.history <= (fail.history || 0)) throw err('invalid_record');
      return saved.slice();
    },
    sheet: (name) => {
      calls.sheet = (calls.sheet || 0) + 1;
      if (fail.sheetThrows) throw err('configuration');
      window.__drive.sheets = window.__drive.sheets || {}; const rows = window.__drive.sheets[name] = window.__drive.sheets[name] || [];
      return {
        list: () => (fail.listDelay ? new Promise((r) => setTimeout(() => r(rows.slice()), fail.listDelay)) : Promise.resolve(rows.slice())),
        save: (item) => { rows.push(item); return Promise.resolve({ created: true }); },
        saveTyped: ({ id, label, date, score, note }) => {
          if (!Number.isInteger(score) || score < 0 || score > 100) return Promise.reject(err('invalid_response'));
          const [y, m, d] = date.split('-').map(Number);
          rows.push({ id, label, savedAt: new Date(y, m - 1, d, 12).toISOString(), answers: { score: null }, typed: true, score, source: 'typed from paper', date, note: note || null });
          return Promise.resolve({ created: true });
        },
        remove: (ids) => { for (const id of ids) rows.splice(rows.findIndex((x) => x.id === id), 1); return Promise.resolve({ removed: ids.length, rows: rows.slice() }); },
      };
    },
    removeChecks: (ids) => {
      if (fail.remove) return Promise.reject(err('delete_stopped'));
      for (const id of ids) { const i = saved.findIndex((x) => x.id === id); if (i < 0) return Promise.reject(err('unknown_check')); saved.splice(i, 1); }
      return Promise.resolve({ removed: ids.length, rows: saved.slice() });
    },
  };
}`;

async function page(browser, fail, path = '/') {
  const ctx = await browser.newContext({ acceptDownloads: true, ...(fail.tz ? { timezoneId: fail.tz } : {}) });
  await ctx.route(ORIGIN + '/**', (route) => {
    let p = new URL(route.request().url()).pathname; if (p.endsWith('/')) p += 'index.html';
    if (p === '/api/v0/v0.8/drive-store.mjs') return route.fulfill({ status: 200, contentType: 'text/javascript', body: fakeStore(fail) });
    if (p === '/api/v0/v0.8/gis.mjs') return route.fulfill({ status: 200, contentType: 'text/javascript', body: 'export const loadGis = () => Promise.resolve();' });
    const f = join(ROOT, p);
    if (!existsSync(f)) return route.fulfill({ status: 404, body: '' });
    let body = readFileSync(f);
    // The visitor counter only sends from the hosts its config lists, and this copy's address is not one of them.
    // countHere adds it inside the test only, so the counter itself can still be tested.
    if (fail.countHere && f.endsWith('sg-obs-config.js')) body = body.toString().replace('"hosts": [', `"hosts": ["${new URL(ORIGIN).host}",`);
    return route.fulfill({ status: 200, contentType: TYPES[extname(f)] || 'application/octet-stream', body });
  });
  // The observability client posts here; tests never reach the real vault.
  await ctx.route('https://dev.send.sgraph.ai/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  // Requests to Google in the tests that ask for them (fail.net): slowed by fail.netDelay, or failed.
  await ctx.route('https://sheets.googleapis.com/**', (route) => (fail.net === 'fail' ? route.abort('failed')
    : new Promise((r) => setTimeout(r, fail.netDelay || 0)).then(() => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"values":[]}' }))));
  const pg = await ctx.newPage();
  if (fail.hint) await pg.addInitScript(() => { if (!sessionStorage.getItem('t')) { sessionStorage.setItem('t', '1'); localStorage.setItem('mykneescore.signed-in-until', String(Date.now() + 600000)); } });
  await pg.goto(ORIGIN + path);
  if (path === '/') await pg.waitForFunction(() => !document.getElementById('driveBox').hidden);
  return pg;
}
const answersOf = (v) => Object.fromEntries(Array.from({ length: 10 }, (_, i) => ['q' + (i + 1), v]));
const SEED = [
  { id: 'fictional0001', savedAt: '2026-11-01T10:00:00.000Z', label: 'Short Knee Score', answers: answersOf(5) },
  { id: 'fictional0002', savedAt: '2026-11-20T10:00:00.000Z', label: 'Short Knee Score', answers: answersOf(7.5) },
];
async function answerAll(pg) {
  for (let i = 1; i <= 10; i++) { await pg.click(`label[for="q${i}b"]`); await pg.waitForTimeout(350); }
  await pg.click('#nextBtn');
  await pg.waitForSelector('#result.show');
}

test('Drive panel flows in the browser', { skip: !chromium && 'Playwright is not installed here' }, async (t) => {
  const browser = await chromium.launch();
  try {
    await t.test('signed in at the start, a failed automatic save can be retried with the button', async () => {
      const pg = await page(browser, { save: 1 });
      await pg.click('[data-open-quiz]');
      await pg.waitForSelector('#driveGate:not([hidden])');
      await pg.click('#driveGateGo');
      await pg.waitForSelector('#driveGateDone:not([hidden])');
      assert.match(await pg.textContent('#driveGateWho'), /signed in with Google as Fictional Tester/);
      await pg.click('#driveGateStart');
      await pg.waitForSelector('#driveGate', { state: 'hidden' });
      await answerAll(pg);
      await pg.waitForFunction(() => window.__drive.calls.save === 1 && !document.getElementById('driveSave').hidden);
      assert.match(await pg.textContent('#driveMsg'), /could not/i);
      await pg.click('#driveSave');
      await pg.waitForFunction(() => window.__drive.saved.length === 1);
      assert.equal(await pg.textContent('#driveMsg'), 'Saved to your Google Drive.');
      assert.equal(await pg.isVisible('#driveSave'), false);
      assert.equal(await pg.$$eval('#driveHistory li', (l) => l.length), 1);
      assert.equal((await pg.evaluate(() => window.__drive.saved[0].answers.q1)), 7.5);
    });
    await t.test('a failed Drive grant leaves the person signed out, and Continue with Google works again', async () => {
      const pg = await page(browser, { grant: 1 });
      await pg.click('[data-open-quiz]');
      await pg.waitForSelector('#driveGate:not([hidden])');
      await pg.click('#driveGateGo');
      await pg.waitForFunction(() => /Drive access/.test(document.getElementById('driveGateMsg').textContent));
      assert.equal(await pg.isVisible('#driveGate'), true);
      await pg.click('#driveGateGo');
      await pg.waitForSelector('#driveGateDone:not([hidden])');
      await pg.click('#driveGateStart');
      await pg.waitForSelector('#driveGate', { state: 'hidden' });
      await answerAll(pg);
      await pg.waitForFunction(() => window.__drive.saved.length === 1);
      assert.equal(await pg.evaluate(() => window.__drive.calls.grant), 2);
    });
    await t.test('without signing in, nothing is saved until the result screen button is used', async () => {
      const pg = await page(browser, {});
      await pg.click('[data-open-quiz]');
      await pg.waitForSelector('#driveGate:not([hidden])');
      // The step before the questions shows no question count or progress (SY-2); they appear with question 1.
      assert.equal(await pg.isVisible('#progressMeta'), false);
      assert.equal(await pg.isVisible('.progress-track'), false);
      await pg.click('#driveGateSkip');
      await pg.waitForSelector('#progressMeta', { state: 'visible' });
      assert.equal(await pg.textContent('#progressMeta'), 'Question 1 of 10');
      await answerAll(pg);
      assert.equal(await pg.evaluate(() => window.__drive.calls.signIn), 0);
      await pg.click('#driveSave');
      await pg.waitForFunction(() => window.__drive.saved.length === 1);
      assert.equal(await pg.textContent('#driveMsg'), 'Saved to your Google Drive.');
    });
    await t.test('observability: on this copy of the site nothing is sent to the visitor counter', async () => {
      const pg = await page(browser, {});
      let posts = 0;
      pg.on('request', (r) => { if (r.url().startsWith('https://dev.send.sgraph.ai/')) posts++; });
      await pg.click('[data-open-quiz]');
      await pg.waitForFunction(() => window.SGObs && window.SGObs.sent().some((n) => n.note && n.note.name === 'quiz.started'));
      const notes = await pg.evaluate(() => window.SGObs.sent());
      assert.ok(notes.every((n) => n.status === 'not sent: counting is off on this copy of the site'), 'every note is held back');
      assert.ok(notes.every((n) => !n.note.vid), 'no visitor code is made');
      assert.equal(posts, 0);
    });
    await t.test('observability: the page view and quiz.started are sealed to the stubbed vault and listed in the panel, with no answer or score', async () => {
      const pg = await page(browser, { seed: SEED, tz: 'Europe/London', countHere: true });
      await pg.click('[data-open-quiz]');
      await pg.waitForFunction(() => window.SGObs && window.SGObs.sent().some((n) => n.note && n.note.name === 'quiz.started'));
      assert.ok((await pg.evaluate(() => window.SGObs.sent().map((n) => n.note.country))).every((c) => c === 'GB'), 'country from the time zone');
      const vids = await pg.evaluate(() => window.SGObs.sent().map((n) => n.note.vid));
      assert.ok(vids.every((v) => /^[0-9a-f]{16}$/.test(v) && v === vids[0]), 'one random visitor code on every note');
      assert.equal(JSON.parse(await pg.evaluate(() => localStorage.getItem('sg.obs.vid'))).id, vids[0]);
      const notes = await pg.evaluate(() => window.SGObs.sent().map((n) => n.note));
      assert.ok(notes.some((n) => n.type === 'view'));
      for (const n of notes) assert.deepEqual(Object.keys(n).filter((k) => !['v', 'type', 'site', 'path', 'pv', 'ref', 'screen', 'agent', 'name', 'value', 'ver', 'via', 'country', 'vid'].includes(k)), []);
      assert.equal(await pg.$$eval('[data-sg-obs-panel] button', (b) => b.length), 1);
    });
    await t.test('signed in at the start with earlier scores: the card lists them before question 1', async () => {
      const pg = await page(browser, { seed: SEED });
      await pg.click('[data-open-quiz]');
      await pg.click('#driveGateGo');
      await pg.waitForSelector('#driveGateRecent:not([hidden])');
      const items = await pg.$$eval('#driveGateList li', (l) => l.map((x) => x.textContent));
      assert.equal(items.length, 2);
      assert.match(items[0], /75 out of 100, Good/);
      assert.match(items[1], /50 out of 100, Pay attention/);
    });
    await t.test('My scores: a trend over two years is evenly spaced, captioned, with band names right of the points (MKS-12)', async () => {
      const old = { id: 'fictional0000', savedAt: '2024-11-01T10:00:00.000Z', label: 'Short Knee Score', answers: answersOf(6) };
      const pg = await page(browser, { seed: [old, ...SEED] }, '/my-scores.html');
      await pg.click('#msGo');
      await pg.waitForSelector('#msHave:not([hidden])');
      assert.match(await pg.getAttribute('#msTrend svg', 'aria-label'), /\(evenly spaced\): 1 Nov 2024 60, 1 Nov 2026 50, 20 Nov 2026 75/);
      assert.match(await pg.textContent('#msTrend .ms-trend-note'), /evenly spaced/);
      const xs = await pg.$$eval('#msTrend .ms-tr-dot', (c) => c.map((d) => Number(d.getAttribute('cx'))));
      assert.equal(xs.length, 3);
      assert.ok(Math.abs((xs[1] - xs[0]) - (xs[2] - xs[1])) < 0.01, 'equal steps');
      const names = await pg.$$eval('#msTrend .ms-tr-bandname', (t) => t.map((e) => e.getBBox().x));
      assert.ok(names.length > 0 && names.every((x) => x > xs[2] + 10), 'band names right of the last point');
    });
    await t.test('My scores: latest, change, trend, table and breakdown from Drive', async () => {
      const pg = await page(browser, { seed: SEED }, '/my-scores.html');
      await pg.click('#msGo');
      await pg.waitForSelector('#msHave:not([hidden])');
      assert.equal(await pg.textContent('#msScore'), '75');
      assert.equal(await pg.textContent('#msBand'), 'Good, 70 to 84');
      assert.match(await pg.textContent('#msChange'), /Up 25 since 1 Nov/);
      assert.equal(await pg.$$eval('#msTrend .ms-tr-dot', (c) => c.length), 2, 'the trend: one point per result');
      assert.match(await pg.getAttribute('#msTrend svg', 'aria-label'), /1 Nov 2026 50, 20 Nov 2026 75/);
      assert.equal(await pg.$$eval('#msTrend .ms-tr-next', (c) => c.length), 1, 'the next-test window');
      assert.equal(await pg.$$eval('#msList li', (r) => r.length), 2);
      assert.match(await pg.textContent('#msList li:first-child'), /20 Nov 2026.*Good · Up 25.*75/);
      assert.equal(await pg.isVisible('#msBars'), false, 'areas folded');
      await pg.click('#msAreas summary');
      assert.equal(await pg.$$eval('#msBars .ms-pair', (b) => b.length), 10);
      assert.match(await pg.textContent('#msBars'), /Comfort50 → 75/);
    });
    await t.test('My scores with nothing saved yet points to the test', async () => {
      const pg = await page(browser, {}, '/my-scores.html');
      await pg.click('#msGo');
      await pg.waitForSelector('#msEmpty:not([hidden])');
    });
    await t.test('signed in earlier in this tab: no card at the start, My scores opens straight to the scores, sign out works', async () => {
      const pg = await page(browser, { resumed: true, seed: SEED });
      await pg.waitForFunction(() => !document.getElementById('driveSignOut').hidden);
      await pg.click('[data-open-quiz]');
      await pg.waitForTimeout(300);
      assert.equal(await pg.isVisible('#driveGate'), false);
      await answerAll(pg);
      await pg.waitForFunction(() => window.__drive.saved.length === 3);
      await pg.click('#driveSignOut');
      await pg.waitForFunction(() => window.__drive.calls.signOut === 1);
      assert.equal(await pg.isVisible('#driveSave'), true);
      const ms = await page(browser, { resumed: true, seed: SEED }, '/my-scores.html');
      await ms.waitForSelector('#msHave:not([hidden])');
      assert.equal(await ms.textContent('#msScore'), '75');
      await ms.click('#account');
      await ms.click('#accountOut');
      await ms.waitForSelector('#msSignin:not([hidden])');
      assert.equal(await ms.isVisible('#accountMenu'), false, 'the menu closes once signed out');
      assert.equal(await ms.getAttribute('#account', 'aria-expanded'), null);
    });
    await t.test('the account control: Sign in signs in from the header; then the initial, first name and the hero line', async () => {
      const pg = await page(browser, { seed: SEED });
      assert.equal((await pg.textContent('#accountText')).trim(), 'Sign in');
      await pg.click('#account');
      await pg.waitForFunction(() => document.getElementById('accountText').textContent === 'Fictional');
      assert.equal(await pg.textContent('#accountInitial'), 'F');
      assert.equal(await pg.$eval('.account-icon', (i) => getComputedStyle(i).display), 'none', 'the person icon gives way to the initial');
      await pg.waitForSelector('#heroMine:not([hidden])');
      assert.match(await pg.textContent('#heroMine'), /Your last saved score: 75 out of 100, Good/);
      assert.equal(await pg.getAttribute('#heroMine a', 'href'), 'my-scores.html');
      assert.equal(pg.url().endsWith('/'), true, 'stayed on the page');
    });
    await t.test('after a save, the hero line names the result just saved, not the earlier one (SY-3), with no extra read', async () => {
      const pg = await page(browser, { seed: SEED });
      await pg.click('#account');
      await pg.waitForSelector('#heroMine:not([hidden])');
      assert.match(await pg.textContent('#heroMine'), /on 20 Nov 2026\./);
      await pg.click('[data-open-quiz]');
      await answerAll(pg);
      await pg.waitForFunction(() => window.__drive.saved.length === 3);
      const today = await pg.evaluate(() => new Date(window.__drive.saved.at(-1).savedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }));
      await pg.waitForFunction((d) => document.getElementById('heroMine').textContent.includes(`on ${d}.`), today);
      assert.doesNotMatch(await pg.textContent('#heroMine'), /20 Nov 2026/);
      assert.equal(await pg.evaluate(() => window.__drive.calls.history), 2, 'one read at sign-in, one after the save: none extra');
    });
    await t.test('My area: your data folded (facts, raw table, CSV, sign out), one result shows no trend yet', async () => {
      const pg = await page(browser, { seed: SEED }, '/my-scores.html');
      await pg.click('#msGo');
      await pg.waitForSelector('#msHave:not([hidden])');
      assert.equal((await pg.textContent('#accountText')).trim(), 'Fictional');
      assert.match(await pg.textContent('#msNext'), /Due now|Next test from/);
      assert.equal(await pg.isVisible('#msFacts'), false, 'your data folded');
      await pg.click('#msData summary');
      assert.match(await pg.textContent('#msFacts'), /2 saved, 1 Nov 2026 to 20 Nov 2026/);
      assert.equal(await pg.isVisible('#msRaw'), false);
      await pg.click('#msRawToggle');
      assert.equal(await pg.getAttribute('#msRawToggle', 'aria-expanded'), 'true');
      assert.equal(await pg.$$eval('#msRaw tbody tr', (r) => r.length), 2);
      assert.match(await pg.textContent('#msRaw tbody tr:first-child'), /Mostly comfortable/);
      const [dl] = await Promise.all([pg.waitForEvent('download'), pg.click('#msCsv')]);
      const csv = await (await import('node:fs')).promises.readFile(await dl.path(), 'utf8');
      assert.match(csv.split('\r\n')[0], /"response_id","saved_at","label","score","source","q1"/);
      assert.equal(csv.trim().split('\r\n').length, 3);
    });
    await t.test('the CSV defuses a label or id that a spreadsheet would read as a formula (MK-2)', async () => {
      const evil = [{ ...SEED[0], id: '=HYPERLINK("x")', label: '+cmd' }];
      const pg = await page(browser, { seed: evil }, '/my-scores.html');
      await pg.click('#msGo');
      await pg.waitForSelector('#msHave:not([hidden])');
      await pg.click('#msData summary');
      const [dl] = await Promise.all([pg.waitForEvent('download'), pg.click('#msCsv')]);
      const row = (await (await import('node:fs')).promises.readFile(await dl.path(), 'utf8')).split('\r\n')[1];
      assert.match(row, /^"'=HYPERLINK\(""x""\)",/);
      assert.match(row, /,"'\+cmd",/);
    });
    await t.test('the account menu on the home page: My scores, Escape, Sign out', async () => {
      const pg = await page(browser, { resumed: true, seed: SEED });
      await pg.waitForFunction(() => document.getElementById('account').dataset.signedIn === '1');
      await pg.click('#account');
      assert.equal(await pg.getAttribute('#account', 'aria-expanded'), 'true');
      assert.equal(await pg.isVisible('#accountMenu a[href="my-scores.html"]'), true);
      await pg.keyboard.press('Escape');
      assert.equal(await pg.isVisible('#accountMenu'), false);
      await pg.click('#account');
      await pg.click('#accountOut');
      await pg.waitForFunction(() => window.__drive.calls.signOut === 1);
      assert.equal((await pg.textContent('#accountText')).trim(), 'Sign in');
      assert.equal(await pg.isVisible('#accountMenu'), false);
      await pg.click('#account');
      assert.equal(await pg.isVisible('#accountMenu'), false, 'signed out, the control signs in rather than opening the menu');
    });
    await t.test('My area: the report of a result, edit its answers and date, add a past score, delete', async () => {
      const pg = await page(browser, { seed: SEED }, '/my-scores.html');
      await pg.click('#msGo');
      await pg.waitForSelector('#msHave:not([hidden])');
      await pg.click('#msLatestReport');
      await pg.waitForSelector('#msReport[open]');
      assert.equal(await pg.textContent('#msReportScore'), '75');
      assert.match(await pg.textContent('#msReportBand'), /Good/);
      assert.match(await pg.textContent('#msReportWhen'), /20 November 2026/);
      assert.equal(await pg.$$eval('#msReportCats .ms-cat', (c) => c.length), 10);
      assert.match(await pg.textContent('#msReportAnswers'), /Mostly comfortable/);
      // Edit from the report: the answers and date come prefilled; change one answer and the date.
      await pg.click('#msReportEdit');
      await pg.waitForSelector('#msEdit[open]');
      assert.equal(await pg.inputValue('#msEditDate'), '2026-11-20');
      assert.match(await pg.textContent('#msEditScore'), /Score: 75 out of 100/);
      await pg.check('input[name="e-q1"][value="10"]');
      assert.match(await pg.textContent('#msEditScore'), /Score: 79 out of 100/);
      await pg.fill('#msEditDate', '2026-11-18');
      await pg.click('#msEditSave');
      await pg.waitForSelector('#msEdit:not([open])', { state: 'attached' });
      let saved = await pg.evaluate(() => window.__drive.saved);
      assert.equal(saved.length, 2, 'the changed result replaced the old one');
      assert.equal(saved.some((x) => x.id === 'fictional0002'), false);
      const edited = saved.find((x) => x.id !== 'fictional0001');
      assert.equal(edited.savedAt, await pg.evaluate(() => new Date(2026, 10, 18, 12).toISOString()), 'local noon in the browser (MKS-5, MKS-6)');
      assert.equal(edited.answers.q1, 10); assert.equal(edited.answers.q2, 7.5); assert.equal(edited.label, 'Short Knee Score');
      assert.equal(await pg.textContent('#msScore'), '79');
      // Add a past score: every question and a date before today.
      await pg.click('#msAdd');
      await pg.waitForSelector('#msEdit[open]');
      assert.equal(await pg.isVisible('#msEditDelete'), false);
      await pg.click('#msEditSave');
      assert.match(await pg.textContent('#msEditMsg'), /date/);
      await pg.fill('#msEditDate', '2026-06-01');
      await pg.click('#msEditSave');
      assert.match(await pg.textContent('#msEditMsg'), /every question/);
      for (let i = 1; i <= 10; i++) await pg.check(`input[name="e-q${i}"][value="2.5"]`);
      await pg.click('#msEditSave');
      await pg.waitForSelector('#msEdit:not([open])', { state: 'attached' });
      saved = await pg.evaluate(() => window.__drive.saved);
      assert.equal(saved.length, 3);
      assert.equal(await pg.$$eval('#msList li', (r) => r.length), 3);
      assert.match(await pg.textContent('#msList li:last-child'), /1 Jun 2026/);
      assert.equal(await pg.textContent('#msScore'), '79', 'a past score does not become the latest');
      // Delete the past one from Every result.
      pg.once('dialog', (d) => d.accept());
      await pg.click('#msList li:last-child .ms-row');
      await pg.click('#msReportEdit');
      await pg.waitForSelector('#msEdit[open]');
      await pg.click('#msEditDelete');
      await pg.waitForSelector('#msEdit:not([open])', { state: 'attached' });
      assert.equal((await pg.evaluate(() => window.__drive.saved)).length, 2);
      assert.equal(await pg.$$eval('#msList li', (r) => r.length), 2);
    });
    await t.test('an edit whose delete fails keeps both and says so', async () => {
      const pg = await page(browser, { seed: SEED, remove: true }, '/my-scores.html');
      await pg.click('#msGo');
      await pg.waitForSelector('#msHave:not([hidden])');
      await pg.click('#msLatestReport');
      await pg.click('#msReportEdit');
      await pg.fill('#msEditDate', '2026-11-19');
      await pg.click('#msEditSave');
      await pg.waitForFunction(() => /could not be removed/.test(document.getElementById('msEditMsg').textContent));
      assert.equal((await pg.evaluate(() => window.__drive.saved)).length, 3);
      await pg.click('#msEditSave');
      assert.equal((await pg.evaluate(() => window.__drive.saved)).length, 3, 'a second Save writes no third copy (ES-1)');
    });
    await t.test('Take the test from My area while signed in: the card waits for the kept sign-in, then closes by itself', async () => {
      const pg = await page(browser, { resumed: true, resumeDelay: 1200, seed: SEED }, '/index.html#quiz');
      await pg.waitForSelector('#driveGate:not([hidden])');
      assert.match(await pg.textContent('#driveGateMsg'), /Checking your Google sign-in/);
      assert.equal(await pg.isDisabled('#driveGateGo'), true);
      await pg.waitForSelector('#driveGate', { state: 'hidden' });
      assert.equal((await pg.textContent('#accountText')).trim(), 'Fictional');
      assert.equal(await pg.isVisible('.q-slide.active'), true, 'straight to question 1');
    });
    await t.test('a check that never ends unlocks the card after 8 s (MKS-1)', async () => {
      const pg = await page(browser, { resumed: true, resumeDelay: 10500, seed: SEED }, '/index.html#quiz');
      await pg.waitForSelector('#driveGate:not([hidden])');
      assert.equal(await pg.isDisabled('#driveGateSkip'), true);
      await pg.waitForFunction(() => !document.getElementById('driveGateSkip').disabled, null, { timeout: 9500 });
      assert.equal(await pg.isDisabled('#driveGateGo'), false);
      await pg.waitForSelector('#driveGate', { state: 'hidden', timeout: 5000 }); // the late sign-in still closes it
    });
    await t.test('not signed in: after the check the card offers sign-in as before', async () => {
      const pg = await page(browser, { resumeDelay: 600 }, '/index.html#quiz');
      await pg.waitForSelector('#driveGate:not([hidden])');
      await pg.waitForFunction(() => !document.getElementById('driveGateGo').disabled);
      assert.equal(await pg.textContent('#driveGateMsg'), '');
      assert.equal(await pg.isDisabled('#driveGateSkip'), false);
    });
    await t.test('My area: the profile (which knee, year of birth, sex), shown in the facts and the report, removable', async () => {
      const pg = await page(browser, { seed: SEED }, '/my-scores.html');
      await pg.click('#msGo');
      await pg.waitForSelector('#msHave:not([hidden])');
      await pg.waitForFunction(() => /Your profile: not filled in/.test(document.getElementById('msProfileLine').textContent));
      await pg.click('#msData summary');
      await pg.click('#msProfileLine button');
      await pg.waitForSelector('#msProfile[open]');
      assert.equal(await pg.isVisible('#msProfileClear'), false);
      await pg.click('#msProfileSave');
      assert.match(await pg.textContent('#msProfileMsg'), /at least one/);
      await pg.fill('#msProfileBorn', '1850');
      await pg.click('#msProfileSave');
      assert.match(await pg.textContent('#msProfileMsg'), /year of birth from 1900/);
      await pg.check('input[name="p-knee"][value="right"]');
      await pg.fill('#msProfileBorn', '1975');
      await pg.click('#msProfileSave');
      await pg.waitForSelector('#msProfile:not([open])', { state: 'attached' });
      assert.match(await pg.textContent('#msProfileLine'), /Your profile: Right knee · born 1975\./);
      assert.equal(await pg.textContent('#msWho'), 'Right knee · born 1975');
      let rows = await pg.evaluate(() => window.__drive.sheets.about);
      assert.equal(rows.length, 1); assert.deepEqual(rows[0].answers, { knee: 'right', born: 1975, sex: null, note: null }); assert.equal(rows[0].label, 'My Knee Score profile');
      // A change keeps one row.
      await pg.click('#account'); await pg.click('#accountMenu a[href="my-scores.html#profile"]');
      await pg.waitForSelector('#msProfile[open]');
      assert.equal(await pg.inputValue('#msProfileBorn'), '1975');
      await pg.check('input[name="p-sex"][value="female"]');
      await pg.click('#msProfileSave');
      await pg.waitForSelector('#msProfile:not([open])', { state: 'attached' });
      rows = await pg.evaluate(() => window.__drive.sheets.about);
      assert.equal(rows.length, 1); assert.equal(rows[0].answers.sex, 'female');
      await pg.click('#msLatestReport');
      assert.equal(await pg.textContent('#msReportWho'), 'Right knee · born 1975 · Female');
      await pg.click('#msReportClose');
      pg.once('dialog', (d) => d.accept());
      await pg.click('#msProfileLine button');
      await pg.click('#msProfileClear');
      await pg.waitForSelector('#msProfile:not([open])', { state: 'attached' });
      assert.equal((await pg.evaluate(() => window.__drive.sheets.about)).length, 0);
      assert.match(await pg.textContent('#msProfileLine'), /Your profile: not filled in/);
      assert.equal((await pg.evaluate(() => window.__drive.saved)).length, 2, 'results untouched');
    });
    await t.test('My area shows the main results before the paper scores and the profile are read (speed, 15 Dec)', async () => {
      const pg = await page(browser, { seed: SEED, resumed: true, listDelay: 1500 }, '/my-scores.html');
      await pg.waitForSelector('#msHave:not([hidden])', { timeout: 1200 });
      assert.match(await pg.textContent('#msPaperMsg'), /Loading your scores typed in from paper/);
      assert.equal(await pg.$$eval('#msList li', (r) => r.length), 2);
      await pg.waitForFunction(() => document.getElementById('msPaperMsg').hidden, null, { timeout: 5000 });
      assert.equal(await pg.evaluate(() => window.__drive.calls.sheet), 2, 'paper, then the profile');
    });
    await t.test('a profile sheet that cannot open: tried once per person, the page carries on (MKS-2)', async () => {
      const pg = await page(browser, { seed: SEED, sheetThrows: true }, '/my-scores.html');
      await pg.click('#msGo');
      await pg.waitForSelector('#msHave:not([hidden])');
      await pg.waitForFunction(() => /Your profile: not filled in/.test(document.getElementById('msProfileLine').textContent));
      await pg.click('#msAdd');
      await pg.fill('#msEditDate', '2026-06-01');
      for (let i = 1; i <= 10; i++) await pg.check(`input[name="e-q${i}"][value="5"]`);
      await pg.click('#msEditSave');
      await pg.waitForSelector('#msEdit:not([open])', { state: 'attached' });
      assert.equal(await pg.evaluate(() => window.__drive.calls.sheet), 2, 'the profile and the paper sheet, each tried once');
      assert.match(await pg.textContent('#msPaperMsg'), /typed in from paper could not be opened/, 'said, not hidden (MKS-8)');
    });
    await t.test('kept sign-in: Drive is set up as after a fresh sign-in, then My area reads; a failed read is said', async () => {
      const pg = await page(browser, { resumed: true, seed: SEED }, '/my-scores.html');
      await pg.waitForSelector('#msHave:not([hidden])');
      assert.equal(await pg.evaluate(() => window.__drive.calls.grant), 1, 'grantDrive after resume, as after Continue with Google');
      const bad = await page(browser, { resumed: true, seed: SEED, history: 1 }, '/my-scores.html');
      await bad.waitForFunction(() => /could not be read/.test(document.getElementById('msMsg').textContent));
      assert.match(await bad.textContent('#msMsg'), /\(invalid_record\)/);
      await bad.click('#msGo');
      await bad.waitForSelector('#msHave:not([hidden])');
    });
    await t.test('kept sign-in whose Drive set-up fails: ended here (nothing half signed in) and said, with the reason', async () => {
      const ms = await page(browser, { resumed: true, seed: SEED, grant: 1 }, '/my-scores.html');
      await ms.waitForFunction(() => /Your kept sign-in could not open your scores/.test(document.getElementById('msMsg').textContent));
      assert.equal(await ms.evaluate(() => window.__drive.calls.signOut), 1);
      assert.equal((await ms.textContent('#accountText')).trim(), 'Sign in');
      const home = await page(browser, { resumed: true, seed: SEED, history: 1 });
      await home.waitForSelector('#heroMine:not([hidden])');
      assert.match(await home.textContent('#heroMine'), /could not be read: .*\(invalid_record\)/);
    });
    await t.test('signed in here earlier (the note): My area shows its loading steps at once, then the scores', async () => {
      const pg = await page(browser, { resumed: true, resumeDelay: 900, hint: true, seed: SEED }, '/my-scores.html');
      await pg.waitForSelector('#msLoading:not([hidden])');
      assert.match(await pg.textContent('#msLoadNow'), /Step 1 of 3: Signing you in/);
      assert.equal(await pg.isVisible('#msGo'), false, 'no sign-in button while it checks');
      assert.equal((await pg.textContent('#accountText')).trim(), 'Signing in...');
      assert.equal(await pg.$$eval('#msLoadSteps li', (l) => l.map((x) => x.dataset.state).join()), 'now,next,next');
      await pg.waitForSelector('#msHave:not([hidden])');
      assert.equal(await pg.isVisible('#msLoading'), false);
    });
    await t.test('the note, but the take-back fails: the note goes and sign-in is offered with why', async () => {
      const pg = await page(browser, { hint: true, seed: SEED }, '/my-scores.html');
      await pg.waitForFunction(() => /earlier sign-in has ended/.test(document.getElementById('msMsg').textContent));
      assert.equal(await pg.isVisible('#msGo'), true);
      assert.equal(await pg.evaluate(() => localStorage.getItem('mykneescore.signed-in-until')), null);
    });
    await t.test('the test with the note: no sign-in card while the kept sign-in is taken back', async () => {
      const pg = await page(browser, { resumed: true, resumeDelay: 1500, hint: true, seed: SEED }, '/index.html#quiz');
      await pg.waitForTimeout(400);
      assert.equal(await pg.isVisible('#driveGate'), false);
      assert.equal(await pg.isVisible('.q-slide.active'), true);
      await pg.waitForFunction(() => document.getElementById('account').dataset.signedIn === '1');
      assert.equal(await pg.isVisible('#driveGate'), false);
    });
    await t.test('Continue with Google leaves the note (a time only); sign out removes it; My area shows its steps', async () => {
      const pg = await page(browser, { seed: SEED }, '/my-scores.html');
      await pg.click('#msGo');
      await pg.waitForSelector('#msHave:not([hidden])');
      const until = Number(await pg.evaluate(() => localStorage.getItem('mykneescore.signed-in-until')));
      assert.ok(until > Date.now() + 50 * 60000 && until < Date.now() + 56 * 60000);
      await pg.click('#account'); await pg.click('#accountOut');
      await pg.waitForSelector('#msSignin:not([hidden])');
      assert.equal(await pg.evaluate(() => localStorage.getItem('mykneescore.signed-in-until')), null);
    });
    await t.test('test Options: a date in the past, answers from the last test before it or the next after, saved under that date', async () => {
      const pg = await page(browser, { resumed: true, seed: SEED });
      await pg.waitForFunction(() => document.getElementById('account').dataset.signedIn === '1');
      await pg.click('[data-open-quiz]');
      await pg.waitForSelector('#quizOptsWrap:not([hidden])');
      await pg.click('#quizOptsBtn');
      assert.equal(await pg.getAttribute('#quizOptsBtn', 'aria-expanded'), 'true');
      await pg.fill('#quizDate', '2026-11-10');
      await pg.check('input[name="quizShow"][value="before"]');
      assert.match(await pg.textContent('#quizOptsNote'), /answers from 1 Nov 2026 \(score 50\)/);
      assert.equal(await pg.$$eval('.q-was', (x) => x.length), 10);
      assert.match(await pg.textContent('.q-slide.active .q-was'), /Your test of 1 Nov 2026: Moderately comfortable/);
      assert.equal(await pg.getAttribute('label[for="q1c"]', 'class'), 'q-was-opt');
      await pg.check('input[name="quizShow"][value="after"]');
      assert.match(await pg.textContent('#quizOptsNote'), /answers from 20 Nov 2026 \(score 75\)/);
      assert.equal(await pg.getAttribute('label[for="q1b"]', 'class'), 'q-was-opt');
      await pg.fill('#quizDate', '2026-12-01');
      assert.match(await pg.textContent('#quizOptsNote'), /no saved test after 1 Dec 2026/);
      await pg.fill('#quizDate', '2026-11-10');
      await pg.click('#quizOptsDone');
      assert.match(await pg.textContent('#quizOptsBtn'), /Options · 10 Nov 2026/);
      await answerAll(pg);
      await pg.waitForFunction(() => window.__drive.saved.length === 3);
      const item = (await pg.evaluate(() => window.__drive.saved))[2];
      assert.equal(item.savedAt, await pg.evaluate(() => new Date(2026, 10, 10, 12).toISOString()), 'local noon in the browser (MKS-6)');
      await pg.waitForFunction(() => /dated 10 Nov 2026/.test(document.getElementById('driveMsg').textContent));
    });
    await t.test('a past test date from New Zealand stays that day (local noon, review MKS-5); the summary line says it', async () => {
      const pg = await page(browser, { resumed: true, seed: SEED, tz: 'Pacific/Auckland' });
      await pg.waitForFunction(() => document.getElementById('account').dataset.signedIn === '1');
      await pg.click('[data-open-quiz]');
      await pg.waitForSelector('#quizOptsWrap:not([hidden])');
      await pg.click('#quizOptsBtn');
      await pg.fill('#quizDate', '2026-12-01');
      await pg.check('input[name="quizShow"][value="before"]');
      assert.equal(await pg.textContent('#quizOptsSummary'), 'Saved as 1 Dec · showing your 20 Nov answers');
      await pg.click('#quizOptsDone');
      await answerAll(pg);
      await pg.waitForFunction(() => window.__drive.saved.length === 3);
      assert.equal((await pg.evaluate(() => window.__drive.saved))[2].savedAt, '2026-11-30T23:00:00.000Z', 'noon on 1 Dec in Auckland');
    });
    await t.test('test Options are hidden when not signed in', async () => {
      const pg = await page(browser, {});
      await pg.click('[data-open-quiz]');
      await pg.click('#driveGateSkip');
      assert.equal(await pg.isVisible('#quizOptsBtn'), false);
    });
    await t.test('a score typed in from a paper test: added, listed, in the trend, its report, edited, deleted, in the CSV', async () => {
      const pg = await page(browser, { seed: SEED }, '/my-scores.html');
      await pg.click('#msGo');
      await pg.waitForSelector('#msHave:not([hidden])');
      await pg.click('#msAdd');
      await pg.waitForSelector('#msEdit[open]');
      assert.equal(await pg.isVisible('#msEditMode'), true, 'a new result offers both ways');
      await pg.check('input[name="e-mode"][value="paper"]');
      assert.equal(await pg.isVisible('#msEditQs'), false);
      await pg.fill('#msEditDate', '2019-05-03');
      await pg.fill('#msEditTyped', '72.5');
      await pg.click('#msEditSave');
      assert.match(await pg.textContent('#msEditMsg'), /whole number from 0 to 100/);
      await pg.fill('#msEditTyped', '72');
      await pg.fill('#msEditNote', 'Fictional: at the clinic');
      assert.equal(await pg.textContent('#msEditNoteCount'), '24 of 500');
      await pg.click('#msEditSave');
      await pg.waitForSelector('#msEdit:not([open])', { state: 'attached' });
      let paper = await pg.evaluate(() => window.__drive.sheets.paper);
      assert.equal(paper.length, 1); assert.equal(paper[0].score, 72); assert.equal(paper[0].date, '2019-05-03'); assert.equal(paper[0].note, 'Fictional: at the clinic');
      assert.equal((await pg.evaluate(() => window.__drive.saved)).length, 2, 'the main sheet is untouched');
      assert.equal(await pg.$$eval('#msList li', (r) => r.length), 3);
      assert.match(await pg.textContent('#msList li:last-child'), /3 May 2019.*typed from paper.*72/);
      assert.equal(await pg.$$eval('#msTrend .ms-tr-dot', (c) => c.length), 3);
      await pg.click('#msList li:last-child .ms-row');
      await pg.waitForSelector('#msReport[open]');
      assert.equal(await pg.textContent('#msReportScore'), '72');
      assert.match(await pg.textContent('#msReportTyped'), /Typed in from a paper test.*Note: Fictional: at the clinic/);
      assert.equal(await pg.isVisible('#msReportBreakdown'), false); assert.equal(await pg.isVisible('#msReportAnswersWrap'), false);
      await pg.click('#msReportEdit');
      await pg.waitForSelector('#msEdit[open]');
      assert.equal(await pg.isVisible('#msEditMode'), false, 'an edit keeps its way');
      assert.equal(await pg.inputValue('#msEditTyped'), '72'); assert.equal(await pg.inputValue('#msEditDate'), '2019-05-03');
      await pg.fill('#msEditTyped', '68');
      await pg.click('#msEditSave');
      await pg.waitForSelector('#msEdit:not([open])', { state: 'attached' });
      paper = await pg.evaluate(() => window.__drive.sheets.paper);
      assert.equal(paper.length, 1, 'saved as a new row, the old one removed'); assert.equal(paper[0].score, 68);
      await pg.click('#msData summary');
      const [dl] = await Promise.all([pg.waitForEvent('download'), pg.click('#msCsv')]);
      const csv = await (await import('node:fs')).promises.readFile(await dl.path(), 'utf8');
      assert.match(csv.split('\r\n')[1], /"68","typed from paper","","",/);
      pg.once('dialog', (d) => d.accept());
      await pg.click('#msList li:last-child .ms-row');
      await pg.click('#msReportEdit');
      await pg.click('#msEditDelete');
      await pg.waitForSelector('#msEdit:not([open])', { state: 'attached' });
      assert.equal((await pg.evaluate(() => window.__drive.sheets.paper)).length, 0);
      assert.equal(await pg.$$eval('#msList li', (r) => r.length), 2);
    });
    await t.test('the profile note: saved with the profile, counted, shown in Your data', async () => {
      const pg = await page(browser, { seed: SEED }, '/my-scores.html');
      await pg.click('#msGo');
      await pg.waitForSelector('#msHave:not([hidden])');
      await pg.click('#msData summary');
      await pg.waitForFunction(() => /not filled in/.test(document.getElementById('msProfileLine').textContent));
      await pg.click('#msProfileLine button');
      await pg.waitForSelector('#msProfile[open]');
      await pg.fill('#msProfileNote', 'Fictional: ACL repair, 2019');
      assert.equal(await pg.textContent('#msProfileNoteCount'), '27 of 500');
      await pg.click('#msProfileSave');
      await pg.waitForSelector('#msProfile:not([open])', { state: 'attached' });
      const rows = await pg.evaluate(() => window.__drive.sheets.about);
      assert.deepEqual(rows[0].answers, { knee: null, born: null, sex: null, note: 'Fictional: ACL repair, 2019' });
      assert.match(await pg.textContent('#msProfileLine'), /Note: Fictional: ACL repair, 2019/);
    });
    await t.test('no checks and a paper sheet that cannot open: the empty card and the message both show (MKS-11)', async () => {
      const pg = await page(browser, { sheetThrows: true }, '/my-scores.html');
      await pg.click('#msGo');
      await pg.waitForSelector('#msEmpty:not([hidden])');
      assert.equal(await pg.isVisible('#msPaperMsg'), true);
      assert.match(await pg.textContent('#msPaperMsg'), /typed in from paper could not be opened/);
    });
    await t.test('the running request to Google is named under the status line, with its time ticking, then goes (Dinis, 17 Dec)', async () => {
      const pg = await page(browser, { seed: SEED, net: 'slow', netDelay: 1500 }, '/my-scores.html');
      await pg.click('#msGo');
      const re = /^Now: Read the rows · request 1 for this step · (\d+\.\d) s so far$/;
      await pg.waitForFunction((src) => new RegExp(src).test(document.querySelector('#msLoadNow + .act .act-now')?.textContent || ''), re.source);
      const first = await pg.textContent('#msLoadNow + .act .act-now');
      await pg.waitForTimeout(500);
      const later = await pg.textContent('#msLoadNow + .act .act-now');
      assert.ok(Number(re.exec(later)[1]) > Number(re.exec(first)[1]), 'the elapsed time ticks');
      assert.equal(await pg.isVisible('#msLoadNow + .act .act-list'), false, 'no request list with debug mode off');
      await pg.waitForSelector('#msView:not([hidden])');
      await pg.waitForFunction(() => document.querySelectorAll('.act:not([hidden])').length === 0);
    });
    await t.test('debug mode: the requests for the step are listed with step, method, host, path, status and time; no token', async () => {
      const pg = await page(browser, { seed: SEED, net: 'slow', netDelay: 600 }, '/my-scores.html?debug=on');
      await pg.click('#msGo');
      await pg.waitForFunction(() => [...document.querySelectorAll('.act-list li')].some((li) => /^Read the rows · GET sheets\.googleapis\.com\/v4\/spreadsheets\/…\/values\/… · 200 · \d+ ms$/.test(li.textContent)));
      const all = await pg.evaluate(() => document.body.innerText);
      assert.ok(!/Bearer|ya29|fictional0000000000000000/.test(all), 'no token and no spreadsheet id on screen');
    });
    await t.test('a failed request to Google ends the running line and is listed as failed; the page says the read failed', async () => {
      const pg = await page(browser, { seed: SEED, net: 'fail' }, '/my-scores.html?debug=on');
      await pg.click('#msGo');
      await pg.waitForFunction(() => /could not be read/.test(document.getElementById('msMsg').textContent));
      await pg.waitForFunction(() => [...document.querySelectorAll('.act-list li.act-bad')].some((li) => /· failed ·/.test(li.textContent)));
      assert.equal(await pg.evaluate(() => [...document.querySelectorAll('.act-now')].some((n) => !n.hidden && n.offsetParent)), false, 'nothing is shown as running');
    });
    await t.test('Save while the paper scores still load: it waits and says so, then saves; no busy refusal (Dinis, 17 Dec)', async () => {
      const pg = await page(browser, { seed: SEED, listDelay: 2500 }, '/my-scores.html');
      await pg.click('#msGo');
      await pg.waitForSelector('#msHave:not([hidden])');
      await pg.click('#msLatestReport'); await pg.waitForSelector('#msReport[open]');
      await pg.click('#msReportEdit'); await pg.waitForSelector('#msEdit[open]');
      await pg.check('input[name="e-q1"][value="10"]');
      await pg.click('#msEditSave');
      await pg.waitForFunction(() => /Waiting for your paper scores and profile/.test(document.getElementById('msEditMsg').textContent));
      assert.equal(await pg.evaluate(() => window.__drive.calls.save), 0, 'nothing is sent while the reads run');
      await pg.waitForSelector('#msEdit:not([open])', { state: 'attached', timeout: 15000 });
      assert.equal(await pg.evaluate(() => window.__drive.calls.save), 1);
      assert.equal(await pg.textContent('#msScore'), '79');
    });
    await t.test('after a Save the list is rebuilt from what was written, without reading Drive again (D2)', async () => {
      const pg = await page(browser, { seed: SEED }, '/my-scores.html');
      await pg.click('#msGo');
      await pg.waitForSelector('#msHave:not([hidden])');
      await pg.waitForFunction(() => window.__drive.calls.sheet >= 2); // the paper and profile reads have run
      const reads = await pg.evaluate(() => window.__drive.calls.history);
      await pg.click('#msLatestReport'); await pg.waitForSelector('#msReport[open]');
      await pg.click('#msReportEdit'); await pg.waitForSelector('#msEdit[open]');
      await pg.check('input[name="e-q1"][value="10"]');
      await pg.click('#msEditSave');
      await pg.waitForSelector('#msEdit:not([open])', { state: 'attached' });
      assert.equal(await pg.evaluate(() => window.__drive.calls.history), reads, 'no second read of the results');
      assert.equal(await pg.textContent('#msScore'), '79');
      assert.equal(await pg.$$eval('#msRawBody tr, #msList li, .ms-row', (r) => r.length) >= 2, true);
    });
    await t.test('a message from a failed Save is cleared when an answer changes (D1, "that looks stuck")', async () => {
      const pg = await page(browser, { seed: SEED, save: 1 }, '/my-scores.html');
      await pg.click('#msGo');
      await pg.waitForSelector('#msHave:not([hidden])');
      await pg.click('#msLatestReport'); await pg.waitForSelector('#msReport[open]');
      await pg.click('#msReportEdit'); await pg.waitForSelector('#msEdit[open]');
      await pg.check('input[name="e-q1"][value="10"]');
      await pg.click('#msEditSave');
      await pg.waitForFunction(() => /could not/i.test(document.getElementById('msEditMsg').textContent));
      await pg.check('input[name="e-q2"][value="10"]');
      assert.equal(await pg.textContent('#msEditMsg'), '');
    });
  } finally { await browser.close(); }
});
