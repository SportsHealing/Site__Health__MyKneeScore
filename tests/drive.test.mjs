// The Short Knee Score saved through the template API's drive-store.mjs (site/api/v0/v0.8, unchanged copy) with this site's config:
// fictional answers only, against an in-memory Google (tests/fake-google.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeGoogle } from './fake-google.mjs';
import { createDriveStore } from '../site/api/v0/v0.8/drive-store.mjs';
import { config } from '../site/js/config.js';
import { questions } from '../site/js/short-knee-score.mjs';
import { scoreOf } from '../site/js/score.mjs';

const painStore = { savePains: async () => ({ created: 0 }), listPains: async () => ({}) };
const open = (env) => createDriveStore({ clientId: `${config.clientProject}-fictionaltestclient.apps.googleusercontent.com`, questions, env,
  questionCount: questions.length, labelRule: config.responseLabel, config, painStore });
const fictional = (id, v) => ({ id, savedAt: '2026-12-13T19:00:00.000Z', label: 'Short Knee Score',
  answers: Object.fromEntries(questions.map((q) => [q.id, v])) });

test('a result is saved to the person\'s own Drive under this site\'s names, encrypted, and read back', async () => {
  const fake = fakeGoogle();
  const store = open(fake.env);
  await store.signIn();
  assert.equal((await store.grantDrive()).exists, false);
  await store.save(fictional('fictional0001', 7.5));
  const back = await store.history();
  assert.equal(back.length, 1);
  assert.equal(scoreOf(back[0].answers), 75);
  const names = [...fake.files.values()].map((f) => f.name).sort();
  assert.deepEqual(names, ['mykneescore-config.json', 'mykneescore-data-key.json']);
  assert.deepEqual([...fake.titles.values()], ['My Knee Score results']);
  // Every answer cell in the sheet is encrypted; no answer value is stored in clear.
  const [header, row] = [...fake.sheets.values()][0];
  for (const q of questions) assert.match(String(row[header.indexOf(q.id)]), /^enc2:/, q.id);
  assert.equal(row[header.indexOf('label')], 'Short Knee Score');
});

test('a label other than the site\'s, or an incomplete result, is refused', async () => {
  const fake = fakeGoogle();
  const store = open(fake.env);
  await store.signIn(); await store.grantDrive();
  await assert.rejects(store.save({ ...fictional('fictional0002', 5), label: 'Something else' }), (e) => e.code === 'invalid_response');
  const partial = fictional('fictional0003', 5); delete partial.answers.q10;
  await assert.rejects(store.save(partial), (e) => e.code === 'invalid_response');
});

test('sharing is off in phase one: no shared report can be made', async () => {
  const fake = fakeGoogle();
  const store = open(fake.env);
  await store.signIn(); await store.grantDrive();
  await store.save(fictional('fictional0004', 10));
  await assert.rejects(store.shareSnapshot({ id: 'fictional0004' }), (e) => e.code === 'disabled');
  assert.equal(config.sharing, false);
});

test('a blocked or closed Google window gives the codes mks-drive.mjs handles (G17 v0.8.0)', async () => {
  const blocked = fakeGoogle();
  blocked.env.gis.initTokenClient = (cfg) => ({ requestAccessToken: () => cfg.error_callback({ type: 'popup_failed_to_open' }) });
  await assert.rejects(open(blocked.env).signIn(), (e) => e.code === 'popup_blocked');
  const closed = fakeGoogle();
  closed.env.gis.initTokenClient = (cfg) => ({ requestAccessToken: () => cfg.error_callback({ type: 'popup_closed' }) });
  await assert.rejects(open(closed.env).signIn(), (e) => ['cancelled', 'consent'].includes(e.code));
});

test('an edit saves the changed result as a new row, then deletes the old one (My area, removeChecks)', async () => {
  const fake = fakeGoogle();
  const store = open(fake.env);
  await store.signIn(); await store.grantDrive();
  await store.save(fictional('fictional0005', 7.5));
  await store.save({ ...fictional('fictional0006', 5), savedAt: '2026-11-01T12:00:00.000Z' });
  const { removed, rows } = await store.removeChecks(['fictional0005']);
  assert.equal(removed, 1);
  assert.deepEqual(rows.map((r) => r.id), ['fictional0006']);
  assert.deepEqual((await store.history()).map((r) => r.id), ['fictional0006']);
  await assert.rejects(store.removeChecks(['fictional0005']), (e) => e.code === 'unknown_check');
});

test('the profile: "My Knee Score about you", encrypted, one row kept, with a note; a profile in the earlier sheet is copied once', async () => {
  const { openProfile, readProfile, writeProfile, clearProfile, profileText } = await import('../site/js/profile.mjs');
  const fake = fakeGoogle();
  const store = open(fake.env);
  await store.signIn(); await store.grantDrive();
  await store.save(fictional('fictional0007', 7.5)); // the data key exists once a result is saved
  // A profile saved by the v0.3 site, in the earlier "profile" sheet (no note).
  const legacy = store.sheet('profile', [
    { id: 'knee', type: 'choice', optional: true, options: [{ value: 'left', label: 'L' }, { value: 'right', label: 'R' }, { value: 'both', label: 'B' }] },
    { id: 'born', type: 'number', optional: true, min: 1900, max: new Date().getFullYear(), step: 1 },
    { id: 'sex', type: 'choice', optional: true, options: [{ value: 'female', label: 'F' }, { value: 'male', label: 'M' }, { value: 'not-said', label: 'N' }] }]);
  await legacy.save({ id: 'fictionalold', savedAt: '2026-12-14T13:00:00.000Z', label: 'My Knee Score profile', answers: { knee: 'right', born: 1975, sex: null } });
  const sheet = openProfile(store);
  const copied = await readProfile(sheet, store);
  assert.deepEqual(copied.answers, { knee: 'right', born: 1975, sex: null, note: null }, 'copied from the earlier sheet');
  assert.equal((await legacy.list()).length, 0, 'the earlier sheet is emptied');
  assert.equal((await readProfile(sheet, store)).id, copied.id, 'copied once');
  await writeProfile(sheet, { knee: 'left', born: 1975, sex: 'female', note: '  Fictional: ACL repair, March 2019  ' });
  assert.equal((await sheet.list()).length, 1, 'one row kept');
  const p = await readProfile(sheet, store);
  assert.deepEqual(p.answers, { knee: 'left', born: 1975, sex: 'female', note: 'Fictional: ACL repair, March 2019' });
  assert.equal(profileText(p), 'Left knee · born 1975 · Female');
  assert.ok([...fake.titles.values()].includes('My Knee Score about you'));
  assert.ok([...fake.files.values()].some((f) => f.name === 'mykneescore.sheet.about.json'));
  const sid = [...fake.titles.entries()].find(([, t]) => t === 'My Knee Score about you')[0];
  const [header, row] = fake.sheets.get(sid).filter((r) => r.length);
  for (const id of ['knee', 'born', 'sex', 'note']) assert.match(String(row[header.indexOf(id)]), /^enc3:/, id);
  await assert.rejects(writeProfile(sheet, { note: 'x'.repeat(501) }), (e) => e.code === 'invalid_response');
  await assert.rejects(writeProfile(sheet, { knee: 'middle' }), (e) => e.code === 'invalid_response');
  await clearProfile(sheet);
  assert.equal(await readProfile(sheet, store), null);
  assert.deepEqual((await store.history()).map((r) => r.id), ['fictional0007'], 'results untouched');
});

test('a removed profile never comes back from the earlier sheet, even if emptying it failed once (review MKS-7)', async () => {
  const { openProfile, readProfile, clearProfile } = await import('../site/js/profile.mjs');
  const fake = fakeGoogle();
  const store = open(fake.env);
  await store.signIn(); await store.grantDrive();
  await store.save(fictional('fictional0009', 5));
  const qs = [
    { id: 'knee', type: 'choice', optional: true, options: [{ value: 'left', label: 'L' }, { value: 'right', label: 'R' }, { value: 'both', label: 'B' }] },
    { id: 'born', type: 'number', optional: true, min: 1900, max: new Date().getFullYear(), step: 1 },
    { id: 'sex', type: 'choice', optional: true, options: [{ value: 'female', label: 'F' }, { value: 'male', label: 'M' }, { value: 'not-said', label: 'N' }] }];
  await store.sheet('profile', qs).save({ id: 'fictionalold2', savedAt: '2026-12-14T13:00:00.000Z', label: 'My Knee Score profile', answers: { knee: 'left', born: null, sex: null } });
  // The first remove on the earlier sheet fails (a network error), after the copy is saved.
  const real = store.sheet.bind(store); let failed = false;
  const flaky = { ...store, sheet: (name, q, o) => { const h = real(name, q, o); if (name !== 'profile') return h;
    return { ...h, list: h.list, remove: (ids) => { if (!failed) { failed = true; return Promise.reject(Object.assign(new Error('network'), { code: 'request' })); } return h.remove(ids); } }; } };
  const sheet = openProfile(store);
  await assert.rejects(readProfile(sheet, flaky));
  assert.equal((await real('profile', qs).list()).length, 1, 'the earlier row is still there');
  await clearProfile(sheet, store);
  assert.equal(await readProfile(sheet, store), null, 'removed stays removed');
  assert.equal((await real('profile', qs).list()).length, 0);
});

test('with a profile in "about you", the earlier sheet is not opened on a read (17 Dec 2026: 9 requests fewer per load)', async () => {
  const { openProfile, readProfile, writeProfile } = await import('../site/js/profile.mjs');
  const fake = fakeGoogle();
  const store = open(fake.env);
  await store.signIn(); await store.grantDrive();
  await store.save(fictional('fictional0010', 5));
  const sheet = openProfile(store);
  await writeProfile(sheet, { knee: 'right', born: null, sex: null, note: null });
  const opened = []; const spy = { ...store, sheet: (name, q, o) => { opened.push(name); return store.sheet(name, q, o); } };
  const before = fake.log.fetches.length;
  assert.equal((await readProfile(sheet, spy)).answers.knee, 'right');
  assert.deepEqual(opened, [], 'the earlier "profile" sheet is not opened');
  assert.ok(!fake.log.fetches.slice(before).some((f) => /sheet\.profile\.json/.test(decodeURIComponent(f.url))), 'its pointer is not looked up');
});

test('saving a profile empties an old copy left in the earlier sheet (review MK-R5)', async () => {
  const { openProfile, readProfile, saveProfileAndTidy } = await import('../site/js/profile.mjs');
  const fake = fakeGoogle();
  const store = open(fake.env);
  await store.signIn(); await store.grantDrive();
  await store.save(fictional('fictional0011', 5));
  const qs = [
    { id: 'knee', type: 'choice', optional: true, options: [{ value: 'left', label: 'L' }, { value: 'right', label: 'R' }, { value: 'both', label: 'B' }] },
    { id: 'born', type: 'number', optional: true, min: 1900, max: new Date().getFullYear(), step: 1 },
    { id: 'sex', type: 'choice', optional: true, options: [{ value: 'female', label: 'F' }, { value: 'male', label: 'M' }, { value: 'not-said', label: 'N' }] }];
  const sheet = openProfile(store);
  await saveProfileAndTidy(sheet, { knee: 'left', born: null, sex: null, note: null }, store);
  await store.sheet('profile', qs).save({ id: 'fictionalleft', savedAt: '2026-12-14T13:00:00.000Z', label: 'My Knee Score profile', answers: { knee: 'right', born: 1970, sex: null } });
  assert.equal((await store.sheet('profile', qs).list()).length, 1, 'an old copy left behind');
  await saveProfileAndTidy(sheet, { knee: 'both', born: null, sex: null, note: null }, store);
  assert.equal((await store.sheet('profile', qs).list()).length, 0, 'emptied by the save');
  assert.equal((await readProfile(sheet, store)).answers.knee, 'both');
});

test('paper scores: typed in, in "My Knee Score paper scores", whole numbers 0 to 100, date from 1990, optional note', async () => {
  const { openPaper, listPaper, savePaper, removePaper } = await import('../site/js/paper.mjs');
  const fake = fakeGoogle();
  const store = open(fake.env);
  await store.signIn(); await store.grantDrive();
  await store.save(fictional('fictional0008', 5));
  const paper = openPaper(store);
  const id = await savePaper(paper, { date: '2019-05-03', score: 72, note: 'Fictional: at the clinic' });
  const rows = await listPaper(paper);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, id); assert.equal(rows[0].score, 72); assert.equal(rows[0].date, '2019-05-03');
  assert.equal(rows[0].source, 'typed from paper'); assert.equal(rows[0].note, 'Fictional: at the clinic');
  assert.equal(rows[0].label, 'Short Knee Score');
  for (const bad of [{ date: '2019-05-03', score: 101 }, { date: '2019-05-03', score: 72.5 }, { date: '1989-12-31', score: 50 }, { date: '2099-01-01', score: 50 }]) {
    await assert.rejects(savePaper(paper, bad), (e) => e.code === 'invalid_response', JSON.stringify(bad));
  }
  assert.ok([...fake.titles.values()].includes('My Knee Score paper scores'));
  await removePaper(paper, [id]);
  assert.equal((await listPaper(paper)).length, 0);
  assert.deepEqual((await store.history()).map((r) => r.id), ['fictional0008'], 'the main sheet is untouched');
});
