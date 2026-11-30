// 吸顶的顶栏：iOS 26 装到主屏幕的 App，最上面没有一条贴着顶边、吸顶 / 固定、底色不透明的栏时，系统在状态栏下面画一条渐变的模糊，
// 把第一行的按钮、大标题糊掉（四个 App 一样，照房屋账本的 .topbar）。这里查：
//   styles.css：.top-bar 从 top: 0 吸顶、底色不透明（录音页里是近黑）、自己让开安全区、有 44px 的一行；大标题不再自己让开安全区（不然多空一截）；
//     推入的页面的 .navbar 本来就是这样（只看没被改坏）；宽屏的侧栏整个吸顶；双栏右栏空着时不多出一截能滚；滚到某一块时让开吸顶的栏；
//   顶层页面（列表、日历、设置）的第一个子元素就是它，导入 / 记一条在里面、不在大标题里，数据变了也还是第一个、只有一个；
//   冷启动真的 app.js（双栏）：左栏的列表、右栏空着时都是它在最上面，看条目时右栏是 .navbar；恢复数据那一屏也是（tests/recovery.test.mjs 冷启动看）；
//   录音页「边录边写」那一屏固定在最上面、底色不透明；
//   键盘 Tab 给的焦点被吸顶的栏挡住时滚出来（ui/dom.js 的 revealOnTab / revealFocused），程序放回的焦点、手指点的不滚。
// 全是编的数据，不访问 GitHub。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { render as renderList } from '../src/views/list.js';
import { render as renderCal } from '../src/views/calendar.js';
import { render as renderSettings } from '../src/views/settings.js';
import { revealFocused, revealOnTab } from '../src/ui/dom.js';
import { memoryStore } from '../src/core/audioStore.js';
import * as state from '../src/core/state.js';
import { makeEntry, normalizeEntry, stamp, live, byNewest } from '../src/core/store.js';
import { setLang, t } from '../src/i18n.js';
import { Element, find, fakeStorage, installDom } from './helpers/dom.mjs';

const cls = (el, c) => (el.className || el.attrs.class || '').split(' ').includes(c);
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };

// ---------- styles.css ----------
const CSS_TEXT = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 行首（可以缩进）是这个选择器的第一条规则，{ } 里的字；没有 → null */
function rule(sel) {
  const m = new RegExp('(^|\\n)[ \\t]*' + esc(sel) + '\\s*\\{([^}]*)\\}').exec(CSS_TEXT);
  return m ? m[2] : null;
}
/** 一条规则里某个属性的值（最后写的那个） */
function decl(body, prop) {
  const all = [...body.matchAll(new RegExp('(?:^|[;\\s])' + esc(prop) + '\\s*:\\s*([^;]+)', 'g'))];
  return all.length ? all[all.length - 1][1].trim() : null;
}

test('styles.css：.top-bar 从 top: 0 吸顶、底色和页面一样且不透明（录音页里是近黑）、自己让开安全区，和 .navbar 同一层', () => {
  const bar = rule('.top-bar');
  assert.ok(bar, '没有 .top-bar');
  assert.equal(decl(bar, 'position'), 'sticky');
  assert.equal(decl(bar, 'top'), '0');
  assert.equal(decl(bar, 'padding-top'), 'env(safe-area-inset-top)', '栏自己从最上面铺到按钮下面');
  assert.equal(decl(bar, 'background'), 'var(--bg)', '不透明：不能是渐变、透明（按钮下半截会透出滚上去的字）');
  assert.equal(decl(rule('.view-record > .top-bar'), 'background'), 'var(--n-bg)', '录音页（近黑）里的安全模式：栏也是近黑');
  const z = Number(decl(bar, 'z-index'));
  assert.equal(z, Number(decl(rule('.navbar'), 'z-index')), '和推入页面的 .navbar 同一层');
  for (const sel of ['.c-more', '.c-side', '.swipe > .ecard']) assert.ok(z > Number(decl(rule(sel), 'z-index')), `盖得住滚上去的 ${sel}`);
  assert.ok(z < Number(decl(rule('#toast'), 'z-index')), '提示条在它上面');
});

test('styles.css：.toolbar 是 44px 的一行、和大标题一样限宽居中；大标题不再自己让开安全区，没有按钮的大标题也不再多空 44px', () => {
  const tb = rule('.toolbar');
  assert.equal(decl(tb, 'min-height'), '44px', '安全区可能是 0：栏自己要有 44px');
  const head = rule('.page-head');
  assert.equal(decl(tb, 'max-width'), decl(head, 'max-width'), '按钮和大标题对齐');
  assert.equal(decl(tb, 'margin'), '0 auto');
  assert.ok(!/env\(safe-area-inset-top/.test(decl(head, 'padding')), '大标题不再让开安全区（栏让开了）：' + decl(head, 'padding'));
  assert.ok(!/(^|\n)[^{}\n]*\.page-head[^{}\n]*\{[^}]*safe-area-inset-top/.test(CSS_TEXT), '任何一条 .page-head 规则都不该再加安全区');
  assert.ok(!CSS_TEXT.includes('.page-head:not(:has(.toolbar))'), '按钮不在大标题里了：去掉「没有按钮时空 44px」那条');
  // 刘海那一侧：按钮的字和大标题一样让开（大标题 max(20px, …) 减去按钮自己 6px 的点按区）
  assert.ok(CSS_TEXT.includes('.toolbar { padding-right: max(14px, calc(env(safe-area-inset-right) - 6px)); }'));
  assert.ok(CSS_TEXT.includes('body[data-layout="phone"] :is(.page-head, .toolbar) { padding-left: max(20px, env(safe-area-inset-left)); }'));
});

test('styles.css：推入页面的 .navbar 还是从 top: 0 吸顶、让开安全区；宽屏的侧栏整个吸顶；双栏右栏空着时不多出一截；滚到某一块时让开吸顶的栏', () => {
  const nav = rule('.navbar');
  assert.equal(decl(nav, 'position'), 'sticky');
  assert.equal(decl(nav, 'top'), '0');
  assert.equal(decl(nav, 'min-height'), 'calc(48px + env(safe-area-inset-top))');
  assert.ok(decl(nav, 'padding').startsWith('env(safe-area-inset-top) '), decl(nav, 'padding'));
  // 宽屏（≥720）的侧栏：整页不滚，吸顶只是让 iOS 认得最上面这一截
  const wide = CSS_TEXT.slice(CSS_TEXT.indexOf('@media (min-width: 720px) {'));
  const side = /\n\s*#side\s*\{([^}]*)\}/.exec(wide)[1];
  assert.equal(decl(side, 'position'), 'sticky');
  assert.equal(decl(side, 'top'), '0');
  assert.equal(decl(side, 'background'), 'var(--side-bg)');
  assert.equal(decl(rule('.detail-empty'), 'min-height'), 'calc(100% - 44px - env(safe-area-inset-top))');
  assert.ok(CSS_TEXT.includes('html:has(#main > .pane > .top-bar), .pane:has(> .top-bar) { scroll-padding-top: calc(44px + env(safe-area-inset-top)); }'));
  assert.ok(CSS_TEXT.includes('html:has(#main > .pane > .navbar), .pane:has(> .navbar) { scroll-padding-top: calc(48px + env(safe-area-inset-top)); }'));
});

test('styles.css：恢复数据那一屏的栏从滚动的容器最上面开始、铺满它的宽（容器不留边，边距在 .page 上）；录音页「边录边写」固定在最上面、底色不透明', () => {
  const screen = rule('.recovery-screen');
  assert.equal(decl(screen, 'overflow'), 'auto', '容器自己滚，栏吸在它最上面');
  assert.equal(decl(screen, 'padding'), null, '容器留了上边、左右的边，栏就不贴顶、窄一截');
  assert.equal(decl(screen, 'background'), 'var(--bg)');
  const page = rule('body .recovery-screen .page');
  assert.ok(page && decl(page, 'padding').startsWith('0 '), '上面不再留（栏让开了状态栏）：' + (page && decl(page, 'padding')));
  assert.ok(/safe-area-inset-bottom/.test(decl(page, 'padding')) && /safe-area-inset-left/.test(decl(page, 'padding')), '刘海、底下的横条放在 .page 上');
  assert.equal(decl(rule('.top-bar + .page > .safe-mode'), 'margin-top'), '8px');
  // 边录边写那一屏是 position: fixed 的一整块：透明的话系统认不出最上面有一块不透明的
  const write = rule('.night.n-write');
  assert.equal(decl(write, 'position'), 'fixed');
  assert.equal(decl(write, 'top'), 'var(--vv-top, 0px)');
  assert.equal(decl(write, 'background'), 'var(--n-bg)');
});

// ---------- 顶层页面 ----------
/** 列表 / 日历：照 tests/swipeView.test.mjs 的最小 ctx */
function listSetup() {
  const d = installDom({ localStorage: fakeStorage(), requestAnimationFrame: () => 0, CSS: { escape: (x) => x } });
  setLang('zh-Hans');
  state.load({ storage: fakeStorage(), locks: null });
  state.mutate(s => {
    s.data.entries.a = makeEntry({ id: 'a', date: '2026-11-04', time: '02:58', text: '👰🏻‍♀️“今天吃什么”' }, 1000);
    s.data.entries.b = makeEntry({ id: 'b', date: '2026-11-01', status: 'inbox', text: '' }, 1000);
  });
  const raw = (id) => state.getState().data.entries[id];
  const pages = [];
  const ctx = {
    t, lang: () => 'zh-Hans', layout: () => 'phone',
    get state() { return state.getState(); }, get local() { return state.getLocal(); }, setLocal: (p) => state.setLocal(p),
    entries: () => live(state.getState()).sort(byNewest), entry: (id) => (id && raw(id)) || null,
    put(e, opts) { state.mutate(s => { s.data.entries[e.id] = normalizeEntry(stamp({ ...e }, s.data.entries[e.id]), e.id); }, opts); return raw(e.id); },
    toast: () => ({ close() {} }), navigate() {}, back() {}, home: () => '/', replaceHash() {}, on: () => () => {}, setListMode() {},
    clipBlob: async () => null,
  };
  const off = state.subscribe(() => queueMicrotask(() => { for (const p of pages) p.onChange({}); }));
  return { ctx, pages, done: () => { for (const p of pages) p.cleanup(); off(); d.restore(); } };
}
/** 第一个子元素是吸顶栏、里面一行 .toolbar；整页只有这一个；大标题在它后面、里面没有按钮那一行 */
function assertBarFirst(main, where) {
  const bar = main.children[0];
  assert.ok(bar && cls(bar, 'top-bar'), `${where}：第一个子元素应该是 .top-bar，是 ${bar && (bar.className || bar.tag)}`);
  assert.equal(bar.children.length, 1);
  assert.ok(cls(bar.children[0], 'toolbar'), `${where}：栏里是一行 .toolbar`);
  assert.equal(main.querySelectorAll('.top-bar').length, 1, `${where}：只有一条`);
  const head = main.querySelector('.page-head');
  assert.ok(head, `${where}：还有大标题`);
  assert.ok(!find(head, el => cls(el, 'toolbar') || cls(el, 'tb-btn')), `${where}：按钮不在大标题里（滚过大标题就不吸了）`);
  return bar.children[0];
}
const hrefs = (toolbar) => toolbar.children.map(a => a.attrs.href);

test('列表、日历：第一个子元素是吸顶栏，导入 / 记一条在里面；数据变了重画页头，栏还是第一个、只有一个', async () => {
  const s = listSetup();
  try {
    for (const [name, render] of [['list', renderList], ['calendar', renderCal]]) {
      const main = new Element('main');
      const page = render(main, { name, path: [], sub: null, query: {}, pane: 'main' }, s.ctx, { swipe: { width: () => 343, reduceMotion: () => true } });
      s.pages.push(page);
      const tb = assertBarFirst(main, name);
      assert.deepEqual(hrefs(tb), ['#/import', '#/new'], name);
      assert.ok(tb.children.every(a => cls(a, 'tb-btn')));
      assert.equal(main.children[1].querySelector('h1').textContent, t('nav.list'), `${name}：大标题紧跟在栏后面`);
      const bar = main.children[0];
      s.ctx.put({ ...s.ctx.entry('a'), text: '👰🏻‍♀️“改过了”' });
      await flush();
      assert.equal(main.children[0], bar, `${name}：重画页头时栏不动`);
      assertBarFirst(main, name + '（重画以后）');
    }
  } finally { s.done(); }
});

test('设置首页：没有按钮也有一行空的吸顶栏，大标题在它后面', async () => {
  const d = installDom({ localStorage: fakeStorage(), matchMedia: () => ({ matches: false, addEventListener() {} }) });
  setLang('zh-Hans');
  state.load({ storage: fakeStorage(), locks: null });
  state.setLocal({ device: 'iPhone', who: 'me', whoAsked: true });
  const audio = memoryStore();
  const ctx = {
    t, lang: () => 'zh-Hans', layout: () => 'phone', build: 'babble-test', device: 'iPhone', bootAt: Date.now() - 1000,
    get state() { return state.getState(); }, get local() { return state.getLocal(); }, setLocal: (p) => state.setLocal(p),
    entry: () => null, tombstone: () => null, removedClips: () => [], storageIssue: () => null, isNight: () => false,
    audio: Object.assign(audio, { estimate: async () => ({ usage: 1000, quota: 1e9 }), persisted: async () => true, persist: async () => true }),
    localOrphans: async () => [], toast: () => ({ close() {} }), confirm: async () => true, navigate() {}, back() {}, guard() {},
    sync: { status: () => ({ on: false, running: false, pendingUp: 0, pendingDown: 0, pendingPurge: 0, oldDevices: [] }) },
    setLang() {}, setTheme() {}, setSetting() {}, updateReady: () => false, on: () => () => {},
  };
  const main = new Element('main');
  const handle = renderSettings(main, { name: 'settings', sub: null, query: {} }, ctx, { purgeEnabled: false });
  try {
    const tb = assertBarFirst(main, 'settings');
    assert.equal(tb.children.length, 0, '空的一行');
    assert.ok(cls(main.children[1], 'page-head'));
    assert.equal(main.children[1].querySelector('h1').textContent, t('nav.settings'));
    await flush();                                   // 存储用量这些是异步读的：读完再拆掉假的 DOM
  } finally { handle.cleanup(); d.restore(); }
});

// ---------- 冷启动 app.js：双栏 ----------
test('冷启动（双栏）：左栏列表、右栏空着时最上面都是吸顶栏；看条目时右栏最上面是 .navbar', async () => {
  const storage = fakeStorage([['babble.local', JSON.stringify({ device: 'iPad', who: 'me', whoAsked: true })]]);
  const loc = { hash: '#/', protocol: 'http:' };
  const locks = { request(name, opts, cb) { return Promise.resolve().then(() => (cb || opts)({ name })); } };
  const dom = installDom({ localStorage: storage, location: loc, history: { state: {}, replaceState(s, title, hash) { loc.hash = hash; } },
    navigator: { languages: ['zh-CN'], userAgent: 'Synthetic', platform: 'Synthetic', locks },
    matchMedia: (q) => ({ matches: /min-width: (720|1000)px/.test(q), addEventListener() {} }),     // ≥1000：双栏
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
    const shell = new Element('div'); shell.className = 'app';
    for (const id of ['side', 'main']) { const el = new Element('div'); el.id = id; shell.append(el); }
    const tabs = new Element('nav'); tabs.id = 'tabs';
    doc.body.append(shell, tabs);
    globalThis.window.__babbleBuild = 'babble-test';
    await import('../src/app.js?test=top-bar');
    app = window.__babble;
    await flush();
    assert.equal(app.ctx.layout(), 'two');
    const { list, detail } = app.mounted;
    assert.equal(list.name, 'list');
    assertBarFirst(list.el, '双栏左栏');
    assert.equal(detail.name, 'empty');
    assert.ok(cls(detail.el.children[0], 'top-bar'), '右栏空着时最上面也是一行吸顶栏');
    assert.ok(cls(detail.el.children[0].children[0], 'toolbar'));
    assert.ok(cls(detail.el.children[1], 'detail-empty'));

    const e = app.ctx.put(app.ctx.newEntry({ date: '2026-11-04', note: '编的备注' }));
    assert.ok(await app.ctx.navigate('/e/' + e.id, { replace: true }));
    await flush();
    assert.equal(app.mounted.detail.name, 'entry');
    assert.equal(app.mounted.detail.el.children[0].tag, 'header');
    assert.ok(cls(app.mounted.detail.el.children[0], 'navbar'), '推入的页面：.navbar 在最上面');
    assertBarFirst(app.mounted.list.el, '看条目时的左栏');

    // 页面画的时候出错 → 安全模式：上面照样一行空的吸顶栏（这里让详情页画气泡时抛错）
    const f = app.ctx.put(app.ctx.newEntry({ date: '2026-11-03', text: '👰🏻‍♀️“编的一句”' }));
    const quiet = console.error;
    Element.prototype.cloneNode = () => { throw new Error('编的出错'); };
    console.error = () => {};
    try {
      assert.ok(await app.ctx.navigate('/e/' + f.id, { replace: true }));
      await flush();
    } finally { delete Element.prototype.cloneNode; console.error = quiet; }
    const safe = app.mounted.detail.el;
    assert.ok(find(safe, el => cls(el, 'safe-mode')), '应该是安全模式：' + safe.textContent);
    assert.ok(cls(safe.children[0], 'top-bar'), '安全模式最上面也是吸顶栏');
    assert.equal(safe.children[0].children[0].children.length, 0);
  } finally { app?.state.setJournal(null); dom.restore(); }
});

// ---------- 键盘给的焦点 ----------
/** 一栏：几个子元素（{ sticky, top, bottom }），焦点给的是第 at 个子元素里的 el（{ top, bottom, tag }） */
function focusCase({ kids, at, el: box, visible = true }) {
  const mk = (tag, r) => { const n = new Element(tag); n.getBoundingClientRect = () => ({ top: r.top, bottom: r.bottom }); return n; };
  const pane = new Element('section');
  const children = kids.map(k => { const c = mk('div', k); c.sticky = !!k.sticky; pane.append(c); return c; });
  const el = mk(box.tag || 'button', box);
  el.matches = (sel) => (sel === ':focus-visible' ? visible : sel.split(',').map(x => x.trim()).includes(el.tag));
  children[at].append(el);
  const scroller = { scrollTop: 500 };
  const real = globalThis.getComputedStyle;
  globalThis.getComputedStyle = (n) => ({ position: n.sticky ? 'sticky' : 'static' });
  try { revealFocused(el, pane, scroller); } finally { globalThis.getComputedStyle = real; }
  return scroller.scrollTop;
}

test('revealFocused：键盘给的焦点在吸顶栏下面 → 往回滚到栏下面再留 8px；没挡着、在栏里、手指点的都不动', () => {
  const kids = [{ sticky: true, top: 0, bottom: 103 }, { top: 103, bottom: 200 }, { top: 200, bottom: 2000 }];
  // 卡片里的按钮整个在栏下面（60–100）：滚回 103 - 60 + 8 = 51
  assert.equal(focusCase({ kids, at: 2, el: { top: 60, bottom: 100 } }), 500 - 51);
  assert.equal(focusCase({ kids, at: 2, el: { top: 300, bottom: 344 } }), 500, '没挡着');
  assert.equal(focusCase({ kids, at: 0, el: { top: 59, bottom: 103 } }), 500, '就在吸顶栏里');
  assert.equal(focusCase({ kids, at: 2, el: { top: 60, bottom: 100 }, visible: false }), 500, '手指、鼠标点的（不是 :focus-visible）');
  // Tab 过去的输入框和按钮一样滚出来（手指点进去的不会到这里：revealOnTab 只管刚按了 Tab 的，见下面）
  assert.equal(focusCase({ kids, at: 2, el: { tag: 'input', top: 50, bottom: 90 } }), 500 - 61);
  assert.equal(focusCase({ kids, at: 2, el: { tag: 'textarea', top: -400, bottom: 900 } }), 0, '滚不过顶');
  // 吸顶的不在它前面（排在后面的吸底按钮条）不算挡着
  assert.equal(focusCase({ kids: [{ top: 0, bottom: 900 }, { sticky: true, top: 800, bottom: 900 }], at: 0, el: { top: 60, bottom: 100 } }), 500);
});

test('revealOnTab：只有刚按了 Tab（Shift+Tab）挪过去的焦点才滚出来；重画以后程序放回焦点（focus({ preventScroll: true })）、别的键、隔了一阵子的、面板里的都不滚', () => {
  const dom = installDom({ getComputedStyle: (n) => ({ position: n.sticky ? 'sticky' : 'static' }) });
  try {
    // 日历滚下去看那天的卡片了：吸顶的栏盖到 44，选中的那天（.cal-day）在 -200（早被滚出去了）
    const box = (tag, top, bottom, sticky = false) => Object.assign(new Element(tag), { sticky, getBoundingClientRect: () => ({ top, bottom }), matches: (q) => q === ':focus-visible' });
    const pane = new Element('section'), bar = box('div', 0, 44, true), page = box('div', -300, 2000), day = box('button', -200, -156), sheetBtn = box('button', -200, -156);
    page.append(day); pane.append(bar, page);
    const sc = { scrollTop: 546 };
    let clock = 1000;
    revealOnTab(dom.doc, (el) => (el === day ? pane : null), (p) => (p === pane ? sc : null), () => clock);
    const key = (k) => { for (const fn of dom.doc.events.keydown) fn({ key: k, target: dom.doc.body }); };
    const focusin = (el) => { for (const fn of dom.doc.events.focusin) fn({ target: el }); };
    focusin(day);
    assert.equal(sc.scrollTop, 546, '没按 Tab：同步拉下来、撤销以后重画放回的焦点不把滚走的页面拉回去');
    key('ArrowDown'); focusin(day);
    assert.equal(sc.scrollTop, 546, '别的键不算');
    key('Tab'); clock += 5; focusin(day);
    assert.equal(sc.scrollTop, 546 - (44 + 200) - 8, 'Tab 挪过去的：露到栏下面再留 8px');
    sc.scrollTop = 546;
    clock += 400; focusin(day);
    assert.equal(sc.scrollTop, 546, '按完 Tab 隔了一阵子再给的焦点不算');
    key('Tab'); focusin(sheetBtn);
    assert.equal(sc.scrollTop, 546, '不在页面的一栏里（面板里）的不管');
  } finally { dom.restore(); }
});

test('app.js 只在 Tab 挪过去的焦点上滚（revealOnTab），不再在每次 focusin 上直接调 revealFocused', () => {
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.match(app, /revealOnTab\(document, el => \(el && el\.closest \? el\.closest\('#main > \.pane'\) : null\), pane => scroller\(pane\)\);/);
  assert.ok(!/addEventListener\('focusin'/.test(app), '程序放回的焦点也会到 focusin');
  assert.ok(!/revealFocused/.test(app.replace(/\/\/.*$/gm, '')));
});
