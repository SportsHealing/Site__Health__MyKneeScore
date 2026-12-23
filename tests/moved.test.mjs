// Old score addresses must keep working: other sites may link to them or embed them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';

const read = (p) => readFileSync(new URL(`../site/${p}`, import.meta.url), 'utf8');
const forward = (attrs, search, hash) => {
  let to = null;
  vm.runInNewContext(read('js/moved.js'), { document: { currentScript: { getAttribute: (k) => attrs[k] ?? null } }, location: { search, hash, replace: (u) => { to = u; } } });
  return to;
};

for (const [from, to, quiz] of [['fk43', 'fk21.html', true], ['sk11', 'sk15.html', true], ['pk7', 'index.html', false]]) {
  test(`${from} forwards to ${to}`, () => {
    const tag = /<script src="\/js\/moved\.js"([^>]*)>/.exec(read(`advanced/${from}.html`));
    assert.ok(tag, 'the page loads moved.js');
    const attrs = Object.fromEntries([...tag[1].matchAll(/(data-[a-z]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    assert.equal(attrs['data-to'], to);
    assert.ok(existsSync(new URL(`../site/advanced/${to}`, import.meta.url)));
    assert.equal(forward(attrs, '', ''), to);
    assert.equal(forward(attrs, '?embed=1', '#quiz'), `${to}?embed=1${quiz ? '#quiz' : ''}`);
  });
}
