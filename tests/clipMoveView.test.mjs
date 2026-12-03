// 录音的 ⋯（详情页、编辑页）和「移到另一条梦话…」「单独成一条」：最小 DOM + 真的 state.js、memoryStore、真的 views/entry.js / editor.js / deleted.js。
// 菜单里有哪几行、什么时候不能点（只有这一段又没字、正在转文字）、移到哪条的面板（同一天 / 前后几天 / 最近的、搜索、已经有这段的不能选）、
// 这条移完就空了先问（留着 / 删掉 / 关掉面板 = 不移）、提示条上的撤销；编辑页有没保存的修改先问「先保存这次的修改吗？」；
// 最近删除里剪辑前的原录音写一句、移走的不列。全是编的数据。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render as renderEntry } from '../src/views/entry.js';
import { render as renderEditor } from '../src/views/editor.js';
import { render as renderDeleted } from '../src/views/deleted.js';
import { applyClipEdit, moveClip } from '../src/core/clipOps.js';
import { transcribe, cancel as sttCancel } from '../src/core/transcribe.js';
import { memoryStore } from '../src/core/audioStore.js';
import * as state from '../src/core/state.js';
import { makeEntry, normalizeEntry, stamp, deletedRecord, goneShas, removedClips, isTombstone, live } from '../src/core/store.js';
import { setLang, t } from '../src/i18n.js';
import { Element, all, find, fakeStorage, installDom } from './helpers/dom.mjs';

const NN = '\u{1F470}\u{1F3FB}‍♀️';
const sha = (c) => c.repeat(64);
const A = sha('a'), B = sha('b'), C = sha('c');
const cls = (el, c) => (el.className || el.attrs.class || '').split(' ').includes(c);
const byCls = (root, c) => find(root, el => cls(el, c));
const allCls = (root, c) => all(root, el => cls(el, c));
const raw = (id) => state.getState().data.entries[id];
const tick = () => new Promise(r => setImmediate(r));
const settle = async (n = 20) => { for (let i = 0; i < n; i++) await tick(); };
Element.prototype.cloneNode = function () { const c = new Element(this.tag); Object.assign(c.attrs, this.attrs); c.className = this.className; c._text = this._text; for (const x of this.children) c.appendChild(x.cloneNode()); return c; };
Element.prototype.scrollIntoView = function () {};
Element.prototype.setSelectionRange = function () {};
Element.prototype.select = function () {};
Element.prototype.prepend = function (el) { el.remove(); this.children.unshift(el); el.parent = this; };
const plainQuery = Element.prototype.querySelector;
Element.prototype.querySelector = function (sel) {
  const m = /^\[data-([\w-]+)="([^"]*)"\]$/.exec(sel || '');
  if (!m) return plainQuery.call(this, sel);
  const k = m[1].replace(/-(\w)/g, (x, c) => c.toUpperCase());
  return find(this, el => el !== this && el.dataset[k] === m[2]) || null;
};
const clip = (s, extra = {}) => ({ sha256: s, mime: 'audio/mp4', bytes: 10, durationSec: 4, origName: '', addedAt: 1000, ...extra });

function setup(entries) {
  const d = installDom({ matchMedia: () => ({ matches: false }), localStorage: fakeStorage(), requestAnimationFrame: (fn) => fn() });
  const mk = d.doc.createElement;
  d.doc.createElement = (tag) => { const el = mk(tag); el.style.setProperty = (k, v) => { el.style[k] = v; }; return el; };
  d.doc.visibilityState = 'visible';
  setLang('zh-Hans');
  state.load({ storage: fakeStorage(), locks: null });
  state.mutate(s => { for (const e of entries) s.data.entries[e.id] = makeEntry(e, 1000); });
  const audio = memoryStore();
  const env = { audio, toasts: [], navs: [], sheets: [], confirms: [], answer: true };
  const ctx = env.ctx = {
    t, lang: () => 'zh-Hans', layout: () => 'phone', audio,
    get state() { return state.getState(); }, get local() { return state.getLocal(); }, setLocal: (p) => state.setLocal(p),
    entry: (id) => { const e = id && raw(id); return e && !isTombstone(e) ? e : null; },
    entries: () => live(state.getState()).filter(e => !isTombstone(e)),
    tombstone: (id) => { const e = id && raw(id); return isTombstone(e) ? e : null; },
    goneShas: () => goneShas(state.getState()), removedClips: () => removedClips(state.getState()), newEntry: (f) => makeEntry(f), saveOk: state.saveOk, undo: state.undo,
    put(e, opts) { const id = e.id; if (ctx.tombstone(id)) return null; state.mutate(s => { s.data.entries[id] = normalizeEntry(stamp({ ...e, id }, s.data.entries[id]), id); }, opts); return ctx.entry(id); },
    update: (id, patch, opts) => (ctx.entry(id) ? ctx.put({ ...ctx.entry(id), ...patch, id }, opts) : null),
    mutate: (fn, opts) => state.mutate(fn, opts),
    toast: (msg, o = {}) => { env.toasts.push({ msg, ...o }); return { close() {} }; },
    confirm: async (o) => { env.confirms.push(o); return env.answer; },
    sheet: (content, o = {}) => {
      const api = { opts: o, body: new Element('div'), closed: false, close() { if (api.closed) return; api.closed = true; if (o.onClose) o.onClose(); } };
      api.content = typeof content === 'function' ? content(api) : content;
      env.sheets.push(api);
      return api;
    },
    back: (p) => env.navs.push('back:' + p),
    navigate: (p, o) => { env.navs.push(p + (o && o.replace ? ' (replace)' : '')); const m = /^\/e\/([^/]+)$/.exec(p); env.route = m ? { name: 'entry', id: decodeURIComponent(m[1]) } : { name: 'other' }; return Promise.resolve(true); },
    get route() { return env.route; },
    guard: (fn) => { env.guard = typeof fn === 'function' ? fn : null; }, home: () => '/', on: () => () => {},
    clipBlob: async () => null, sync: { status: () => ({ on: false }) }, restore: () => null, trashInfo: () => ({ shownAt: null }),
  };
  env.openEntry = (id) => { env.main = new Element('main'); env.route = { name: 'entry', id }; env.page = renderEntry(env.main, { id }, ctx, { purgeEnabled: true }); return env.main; };
  env.lastSheet = () => env.sheets[env.sheets.length - 1];
  env.row = (sheet, act) => find(sheet.content, el => el.tag === 'button' && el.dataset.act === act);
  env.done = () => { if (env.page && env.page.cleanup) env.page.cleanup(); d.restore(); };
  return env;
}
const fire = (el) => el.fire('click');

test('详情页：每段录音名字右边一个 ⋯（读屏念「…的更多操作」）；菜单：剪辑… / 移到另一条梦话… / 单独成一条 / 改名字；剪辑… 打开剪辑页', async () => {
  const env = setup([{ id: 's', date: '2026-11-04', text: `${NN}“编的一句”`, audio: [clip(A, { name: '下雨了' }), clip(B)] }]);
  try {
    const main = env.openEntry('s');
    const more = allCls(main, 'e-clip-more');
    assert.equal(more.length, 2);
    assert.equal(more[0].attrs['aria-label'], '「下雨了」的更多操作');
    await fire(more[0]);
    const s = env.lastSheet();
    assert.equal(s.opts.title, '下雨了');
    assert.deepEqual(all(s.content, el => el.tag === 'button').map(b => b.dataset.act), ['edit', 'move', 'split', 'rename']);
    assert.ok(env.row(s, 'edit').textContent.includes(t('clip.menuEditHint')));
    assert.ok(!env.row(s, 'split').disabled);
    await fire(env.row(s, 'edit'));
    assert.equal(s.closed, true);
    assert.deepEqual(env.navs, ['/e/s/clip/' + A]);
  } finally { env.done(); }
});

test('单独成一条不能点：这条只有这一段、又没有字（写着为什么）；正在转文字的那段：剪辑、移动都不能点', async () => {
  const env = setup([{ id: 's', date: '2026-11-04', audio: [clip(A)] }]);
  try {
    const main = env.openEntry('s');
    await fire(byCls(main, 'e-clip-more'));
    const s = env.lastSheet(), split = env.row(s, 'split');
    assert.equal(split.disabled, true);
    assert.ok(split.textContent.includes(t('clip.menuOnlyOne')));
    assert.ok(!env.row(s, 'move').disabled);
    // 正在转文字（任务的 key 是「条目 id|sha」）：卡在读录音那一步不动的假任务
    const run = transcribe({ blob: () => new Promise(() => {}), key: 's|' + A }, { Worker: function () {}, mobile: false });
    run.catch(() => {});
    await settle();
    await fire(byCls(main, 'e-clip-more'));
    const s2 = env.lastSheet();
    for (const act of ['edit', 'move', 'split']) {
      assert.equal(env.row(s2, act).disabled, true, act);
      assert.ok(env.row(s2, act).textContent.includes(t('clip.menuBusyStt')), act);
    }
    assert.ok(!env.row(s2, 'rename').disabled);
    sttCancel();
  } finally { env.done(); }
});

test('移到另一条：面板里同一天 / 前后几天 / 最近的；已经有这段录音的不能选；搜索；点一条就移（这条拿掉、那条加上），提示条撤销 → 回来', async () => {
  const env = setup([
    { id: 's', date: '2026-11-04', time: '03:00', text: `${NN}“这条”`, audio: [clip(A, { name: '下雨了' }), clip(B)] },
    { id: 'x', date: '2026-11-04', time: '01:00', text: `${NN}“同一天的”` },
    { id: 'y', date: '2026-11-05', text: `${NN}“第二天的”`, audio: [clip(A)] },
    { id: 'z', date: '2026-09-01', status: 'inbox', audio: [clip(C)] },
  ]);
  try {
    const main = env.openEntry('s');
    await fire(allCls(main, 'e-clip-more')[0]);
    await fire(env.row(env.lastSheet(), 'move'));
    const pick = env.lastSheet();
    assert.equal(pick.opts.title, '把「下雨了」移到…');
    const heads = allCls(pick.content, 'mv-h').map(x => x.textContent);
    assert.deepEqual(heads, ['同一天', '前后几天', '最近的']);
    const rows = allCls(pick.content, 'mv-row');
    assert.deepEqual(rows.map(r => r.dataset.id), ['x', 'y', 'z']);
    assert.equal(rows[1].disabled, true, 'y 已经有这段录音');
    assert.ok(rows[1].textContent.includes(t('move.has')));
    assert.ok(rows[2].textContent.includes(t('entry.inbox')) && rows[2].textContent.includes('🎙 1 段 · 0:04') && rows[2].textContent.includes(t('move.noText')));
    // 搜索：只剩搜到的
    const q = byCls(pick.content, 'mv-q');
    assert.equal(q.attrs.placeholder, t('move.search'));
    q.value = '同一天'; await q.fire('input');
    assert.ok(byCls(pick.content, 'mv-found').textContent.includes('找到 1 条'));
    q.value = '没有这一句'; await q.fire('input');
    assert.ok(pick.content.textContent.includes(t('move.none')));
    assert.ok(!pick.content.textContent.includes('null'), '没找到的时候下面什么都没有（不是「null」）');
    assert.equal(allCls(pick.content, 'mv-row').length, 0);
    q.value = ''; await q.fire('input');
    await fire(allCls(pick.content, 'mv-row')[0]);
    await settle();
    assert.equal(pick.closed, true);
    assert.deepEqual([raw('s').audio.map(a => a.sha256), raw('x').audio.map(a => a.sha256)], [[B], [A]]);
    assert.equal(raw('x').audio[0].name, '下雨了');
    const tip = env.toasts.at(-1);
    assert.equal(tip.msg, '已移到凌晨1:00那条', '同一天的：只说时间（手机上一行）');
    assert.equal(tip.action.label, t('common.undo'));
    assert.deepEqual(env.navs, [], '这条还有录音：留在这一页');
    assert.deepEqual(removedClips(state.getState()), [], '最近删除里不列移走的');
    tip.action.run();
    assert.deepEqual([raw('s').audio.map(a => a.sha256), raw('x').audio.map(a => a.sha256)], [[A, B], []]);
    assert.equal(env.toasts.at(-1).msg, t('common.undone'));
    // 再点一次撤销（已经撤过了）：撤不了，不改数据
    tip.action.run();
    assert.equal(env.toasts.at(-1).msg, t('move.undoFail'));
  } finally { env.done(); }
});

test('移动的提示条短：别的日子说月日和时间，不同年才带年份，不带原话', async () => {
  const env = setup([
    { id: 's', date: '2026-11-04', time: '03:00', text: `${NN}“这条”`, audio: [clip(A), clip(B)] },
    { id: 't', date: '2026-11-05', time: '02:00', text: `${NN}“第二天的一句很长很长很长很长的话”` },
    { id: 'u', date: '2025-12-30', text: `${NN}“去年的”` },
  ]);
  try {
    env.openEntry('s');
    const moveTo = async (k, id) => {
      await fire(allCls(env.main, 'e-clip-more')[k]);
      await fire(env.row(env.lastSheet(), 'move'));
      await fire(allCls(env.lastSheet().content, 'mv-row').find(r => r.dataset.id === id));
      await settle();
      return env.toasts.at(-1).msg;
    };
    assert.equal(await moveTo(0, 't'), '已移到11月5日 凌晨2:00那条');
    env.page.onChange({});
    assert.equal(await moveTo(0, 'u'), '已移到2025年12月30日那条');
  } finally { env.done(); }
});

test('这条移完就空了：先问（关掉面板 = 不移；留着；删掉 → 进最近删除，撤销 → 恢复）；单独成一条：新的一条待整理，撤销就丢掉', async () => {
  const env = setup([{ id: 's', date: '2026-11-04', audio: [clip(A)] }, { id: 'x', date: '2026-11-04', text: `${NN}“那条”` }]);
  try {
    const main = env.openEntry('s');
    const moveTo = async () => {
      await fire(byCls(env.main, 'e-clip-more'));
      await fire(env.row(env.lastSheet(), 'move'));
      allCls(env.lastSheet().content, 'mv-row')[0].fire('click');       // 不等：它在等下面那个面板的回答
      await settle();
      return env.lastSheet();
    };
    let ask = await moveTo();
    assert.equal(ask.opts.title, t('move.emptyTitle'));
    assert.ok(ask.content.textContent.includes('里就没有录音也没有字了'));
    ask.close();                                  // ✕：什么都不做
    await settle();
    assert.deepEqual(raw('s').audio.map(a => a.sha256), [A]);
    ask = await moveTo();
    assert.deepEqual(ask.opts.foot.map(b => b.textContent), [t('move.emptyKeep'), t('move.emptyDelete')]);
    await fire(ask.opts.foot[1]);                 // 移过去，删掉这条
    await settle();
    assert.equal(raw('s').deleted, true);
    assert.deepEqual(raw('x').audio.map(a => a.sha256), [A]);
    const tip = env.toasts.at(-1);
    assert.equal(tip.msg, t('move.doneDeleted'));
    assert.deepEqual(env.navs, ['/e/x (replace)'], '不停在已经删除的这条上：换到录音去的那条');
    tip.action.run();
    assert.equal(raw('s').deleted, undefined);
    assert.deepEqual([raw('s').audio.map(a => a.sha256), raw('x').audio.map(a => a.sha256)], [[A], []]);
    assert.deepEqual(env.navs, ['/e/x (replace)', '/e/s (replace)'], '撤销：换回这条');
  } finally { env.done(); }
  // 单独成一条（这条还有字，不用问）
  const env2 = setup([{ id: 's', date: '2026-11-04', text: `${NN}“这条”`, audio: [clip(A), clip(B, { startedAt: Date.UTC(2026, 10, 3, 19, 5) })], tz: 'Asia/Shanghai' }]);
  try {
    env2.openEntry('s');
    await fire(allCls(env2.main, 'e-clip-more')[1]);
    await fire(env2.row(env2.lastSheet(), 'split'));
    await settle();
    const made = live(state.getState()).find(e => e.id !== 's');
    assert.deepEqual([made.status, made.date, made.time, made.timeSource, made.audio.map(a => a.sha256)], ['inbox', '2026-11-04', '03:05', 'recorder', [B]]);
    const tip = env2.toasts.at(-1);
    assert.equal(tip.msg, '已单独成一条：凌晨3:05（待整理）');
    assert.deepEqual(env2.navs, []);
    tip.action.run();
    assert.deepEqual([raw(made.id).deleted, raw(made.id).discarded], [true, true]);
    assert.deepEqual(raw('s').audio.map(a => a.sha256), [A, B]);
  } finally { env2.done(); }
});

test('编辑页：⋯ 在名字和「移除」中间；没有修改 → 直接去剪辑页（换掉编辑页）；有没保存的修改 → 先问，「保存并继续」保存了再移；取消就什么都不做', async () => {
  const env = setup([{ id: 'e', date: '2026-11-04', text: '旧文字', audio: [clip(A), clip(B)] }]);
  const open = () => { env.main = new Element('main'); env.page = renderEditor(env.main, { sub: 'edit', id: 'e', query: {} }, env.ctx, {}); return env.main; };
  try {
    let main = open();
    const more = allCls(main, 'ed-clip-more');
    assert.equal(more.length, 2);
    await fire(more[0]);
    assert.deepEqual(all(env.lastSheet().content, el => el.tag === 'button').map(b => b.dataset.act), ['edit', 'move', 'split'], '编辑页里改名字在下面的「名字」');
    await fire(env.row(env.lastSheet(), 'edit'));
    await settle();
    assert.equal(env.confirms.length, 0);
    assert.deepEqual(env.navs, ['/e/e/clip/' + A + ' (replace)']);
    assert.equal(env.guard(), false);
    env.page.cleanup();
    // 改了字没保存：先问
    env.navs.length = 0;
    main = open();
    const ta = find(main, el => el.id === 'ed-text');
    ta.value = '新文字'; await ta.fire('input');
    env.answer = false;
    await fire(allCls(main, 'ed-clip-more')[1]);
    await fire(env.row(env.lastSheet(), 'move'));
    await settle();
    assert.equal(env.confirms.at(-1).message, t('edit.clipNowMsg'));
    assert.equal(env.confirms.at(-1).confirmLabel, t('edit.clipNowOk'));
    assert.deepEqual([env.navs, raw('e').text], [[], '旧文字'], '取消：不保存、不走');
    env.answer = true;
    const before = env.sheets.length;
    await fire(allCls(main, 'ed-clip-more')[1]);
    await fire(env.row(env.lastSheet(), 'move'));
    await settle();
    assert.equal(raw('e').text, '新文字', '先保存了');
    assert.deepEqual(env.navs, ['back:/e/e']);
    const pick = env.sheets.slice(before).find(s => (s.opts.cls || '').includes('mv-sheet'));
    assert.ok(pick, '回到详情页，「移到…」的面板打开');
    assert.ok(pick.opts.title.includes('录音 2'));
  } finally { env.done(); }
});

test('最近删除：剪辑换下来的原来那段写「剪辑前的原录音」；移到别的条目去的不列、删除了的那条也不算它', async () => {
  const env = setup([{ id: 'e', date: '2026-11-04', text: `${NN}“编的”`, audio: [clip(A), clip(B)] }, { id: 'x', date: '2026-11-04', text: `${NN}“那条”` }]);
  try {
    const out = clip(sha('1'), { addedAt: Date.now() });
    state.mutate(s => applyClipEdit(s, { entryId: 'e', outs: [{ changed: true, sha: out.sha256, item: out, uses: [A], anchor: A }, { changed: false, sha: B, uses: [B], anchor: B }], dropped: [] }));
    state.mutate(s => moveClip(s, { srcId: 'e', sha: B, dstId: 'x' }));
    const main = new Element('main');
    const player = () => { const el = new Element('div'); el.destroy = () => {}; return el; };
    const page = renderDeleted(main, { name: 'deleted' }, env.ctx, { purgeEnabled: true, player });
    const rows = allCls(main, 'del-clip');
    assert.equal(rows.length, 1, '移走的那段不列');
    assert.ok(byCls(rows[0], 'del-edited').textContent === t('deleted.clipEdited'));
    // 这条删除了：它的「移除的录音」跟着它，那一行说的段数不算移走的
    state.mutate(s => { s.data.entries.e = deletedRecord(s.data.entries.e); });
    page.onChange();
    const entryRow = allCls(main, 'del-row').find(r => !cls(r, 'del-clip'));
    assert.ok(entryRow.textContent.includes('另有 1 段移除的录音会一起删掉'), entryRow.textContent);
    page.cleanup();
  } finally { env.done(); }
});
