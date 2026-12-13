// 剪辑录音的地址：冷启动真的 app.js，#/e/<id>/clip/<sha> 打开剪辑页（手机上整页、双栏时在右栏；sha 大写也认），
// #/e/<id>/clip 后面没有 sha 就是详情页。录音不在本机、没开同步：只说一句「联网同步以后才能剪辑」。全是编的数据，不访问 GitHub。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLang, t } from '../src/i18n.js';
import { blankState } from '../src/core/store.js';
import { Element, find, fakeStorage, installDom } from './helpers/dom.mjs';

const cls = (el, c) => (el.className || el.attrs.class || '').split(' ').includes(c);
const flush = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const A = 'a'.repeat(64);
// 播放器要的几样（同 tests/importViews.test.mjs）
Element.prototype.cloneNode = function () { const c = new Element(this.tag); Object.assign(c.attrs, this.attrs); c.className = this.className; c._text = this._text; for (const x of this.children) c.appendChild(x.cloneNode()); return c; };
const plainQuery = Element.prototype.querySelector;
Element.prototype.querySelector = function (sel) {
  const m = /^\[data-([\w-]+)="([^"]*)"\]$/.exec(sel || '');
  if (!m) return plainQuery.call(this, sel);
  const k = m[1].replace(/-(\w)/g, (x, c) => c.toUpperCase());
  return find(this, el => el !== this && el.dataset[k] === m[2]) || null;
};

test('冷启动：#/e/<id>/clip/<sha> → 剪辑页（双栏时在右栏，左栏照旧是列表）；没有 sha → 详情页', async () => {
  const st = blankState();
  st.settings.nightOpensRecorder = false;                 // 夜里跑测试也停在列表（不进录音页）
  const storage = fakeStorage([['babble.state', JSON.stringify(st)], ['babble.local', JSON.stringify({ device: 'Mac', who: 'me', whoAsked: true })]]);
  const loc = { hash: '#/', protocol: 'http:' };
  const locks = { request(name, opts, cb) { return Promise.resolve().then(() => (cb || opts)({ name })); } };
  let wide = false;
  const dom = installDom({ localStorage: storage, location: loc, history: { state: {}, replaceState(s, title, hash) { loc.hash = hash; }, back() {} },
    navigator: { languages: ['zh-CN'], userAgent: 'Synthetic', platform: 'Synthetic', locks },
    matchMedia: (q) => ({ get matches() { return wide && /min-width: (720|1000)px/.test(q); }, addEventListener() {} }),
    fetch: () => new Promise(() => {}),
    indexedDB: { open() {
      const request = {};
      queueMicrotask(() => {
        request.result = { transaction() { const tx = { objectStore: () => ({ getAll: () => ({ result: [] }) }) }; queueMicrotask(() => tx.oncomplete?.()); return tx; } };
        request.onsuccess();
      });
      return request;
    } },
    MutationObserver: class { observe() {} disconnect() {} }, requestAnimationFrame: () => 0, CSS: { escape: (x) => x },
    setInterval: () => 0, setTimeout: () => 0 });
  let app = null;
  try {
    const doc = dom.doc;
    doc.visibilityState = 'visible';
    const mk = doc.createElement;
    doc.createElement = (tag) => { const el = mk(tag); el.style.setProperty = (k, v) => { el.style[k] = v; }; return el; };
    const shell = new Element('div'); shell.className = 'app';
    for (const id of ['side', 'main']) { const el = new Element('div'); el.id = id; shell.append(el); }
    const tabs = new Element('nav'); tabs.id = 'tabs';
    doc.body.append(shell, tabs);
    globalThis.window.__babbleBuild = 'babble-test';
    await import('../src/app.js?test=clip-route');
    app = window.__babble;
    setLang('zh-Hans');
    await flush();
    const e = app.ctx.put(app.ctx.newEntry({ date: '2026-11-04', text: '编的一句', audio: [{ sha256: A, mime: 'audio/mp4', bytes: 10, durationSec: 3, origName: '', addedAt: 1 }] }));
    // 手机：整页
    assert.ok(await app.ctx.navigate('/e/' + e.id + '/clip/' + A.toUpperCase(), { replace: true }));
    await flush();
    const m = app.mounted.main;
    assert.equal(m.name, 'entry');
    assert.deepEqual([m.params.sub, m.params.clip], ['clip', A]);
    assert.ok(cls(m.el.children[0], 'navbar'), '最上面是吸顶的 .navbar');
    assert.ok(m.el.textContent.includes(t('cedit.title')));
    assert.ok(m.el.textContent.includes(t('cedit.offline')), m.el.textContent);
    assert.ok(!m.el.textContent.includes(t('cedit.notHere')), 'sha 大写也认得');
    // 没有 sha：详情页
    assert.ok(await app.ctx.navigate('/e/' + e.id + '/clip', { replace: true }));
    await flush();
    assert.equal(app.mounted.main.params.sub, null);
    assert.ok(find(app.mounted.main.el, el => cls(el, 'e-clip-more')), '详情页：录音名字旁边有 ⋯');
    // 双栏：剪辑页在右栏
    wide = true;
    assert.ok(await app.ctx.navigate('/e/' + e.id + '/clip/' + A, { replace: true }));
    await flush();
    assert.equal(app.mounted.list.name, 'list');
    assert.equal(app.mounted.detail.name, 'entry');
    assert.ok(app.mounted.detail.el.textContent.includes(t('cedit.title')));
  } finally { app?.state.setJournal(null); dom.restore(); }
});
