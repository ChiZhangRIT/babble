// 剪辑录音那一页（views/clipedit.js）：最小 DOM + 真的 state.js、memoryStore（录音库）、真的 clipEdit / clipOps / m4a.js；
// 解码器、编码器是假的（tests/helpers/fakeCodec.mjs：假的 OfflineAudioContext 认 WAV 和假编码器编出来的 m4a），声音是编的 tone()。
// 打开 → 读取 → 能剪；按钮不能点时写着为什么；±0.1 秒、把手的读屏文字；这一页里的撤销；只留选中的 + 保存（新的 m4a、原来的进最近删除、提示条能撤销、回详情页）；
// 分成两段（第二段「名字（2）」）、合并回来（看作没改）；编不了 m4a 存 WAV；解不开、不在本机、太长、删除了、永久删除了；
// 打开着的时候这段被别的设备移走（不能保存）；存到一半条目变了（不保存、刚存的删掉）；离开时先问。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render, fmtTenths } from '../src/views/clipedit.js';
import { memoryStore } from '../src/core/audioStore.js';
import * as state from '../src/core/state.js';
import { makeEntry, normalizeEntry, stamp, deletedRecord, purgedRecord, goneShas, removedClips, isTombstone, live } from '../src/core/store.js';
import { readMp4Meta } from '../src/core/mp4meta.js';
import { setLang, t } from '../src/i18n.js';
import { Element, all, find, fakeStorage, installDom } from './helpers/dom.mjs';
import { tone, wavBytes, fakeBrowser } from './helpers/fakeCodec.mjs';

const SR = 24000;
const cls = (el, c) => (el.className || el.attrs.class || '').split(' ').includes(c);
const byCls = (root, c) => find(root, el => cls(el, c));
const allCls = (root, c) => all(root, el => cls(el, c));
const raw = (id) => state.getState().data.entries[id];
const tick = () => new Promise(r => setImmediate(r));
async function until(fn, what = 'until', n = 4000) { for (let i = 0; i < n; i++) { if (fn()) return; await tick(); } assert.fail('等不到：' + what); }
async function quiet(fn) { const w = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = w; } }
/** 给监听器一个像样的事件（假的 DOM 的 fire 只给 target） */
async function ev(el, type, props = {}) { for (const fn of [...(el.events[type] || [])]) await fn({ target: el, preventDefault() {}, stopPropagation() {}, ...props }); }
Element.prototype.setPointerCapture = function () {};

/** 编的 WAV（24 kHz 单声道）存进录音库 → 条目里的一项 */
async function wavClip(audio, seed, sec, extra = {}) {
  const blob = new Blob([wavBytes([tone(Math.round(sec * SR), seed)], SR)], { type: 'audio/wav' });
  const r = await audio.putClip(blob, { mime: 'audio/wav' });
  return { sha256: r.sha256, mime: 'audio/wav', bytes: r.bytes, durationSec: sec, origName: '', addedAt: 1000, ...extra };
}

class FakeAudio {
  constructor() { this.events = {}; this.currentTime = 0; this.paused = true; this.src = ''; FakeAudio.last = this; }
  addEventListener(k, f) { (this.events[k] ||= new Set()).add(f); }
  removeEventListener(k, f) { this.events[k]?.delete(f); }
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  load() {}
  removeAttribute(k) { this[k] = ''; }
}

/** 照着 app.js 的 ctx；undoLabel 的提示条记进 env.toasts（{ msg, undo: true }） */
async function setup({ clips = null, m4a = fakeBrowser().opts, mobile = false, limits, sync = false, entry = {}, focus = 0 } = {}) {
  const d = installDom({ localStorage: fakeStorage() });
  d.doc.visibilityState = 'visible';
  setLang('zh-Hans');
  state.load({ storage: fakeStorage(), locks: null });
  const audio = memoryStore();
  const env = { audio, toasts: [], navs: [], guard: null, guardMsg: null, deletes: [] };
  const del = audio.deleteClip;
  audio.deleteClip = async (sha) => { env.deletes.push(sha); return del(sha); };
  const list = clips ? await clips(audio) : [await wavClip(audio, 3, 2, { name: '下雨了' }), await wavClip(audio, 5, 1.5)];
  state.mutate(s => { s.data.entries.e = makeEntry({ id: 'e', date: '2026-11-04', time: '02:58', text: '编的一句', audio: list, ...entry }, 1000); });
  const off = state.subscribe((s, info) => { if (info.undoLabel) env.toasts.push({ msg: info.undoLabel, undo: true }); });
  const ctx = env.ctx = {
    t, lang: () => 'zh-Hans', layout: () => 'phone', audio,
    get state() { return state.getState(); }, get local() { return state.getLocal(); },
    entry: (id) => { const e = id && raw(id); return e && !isTombstone(e) ? e : null; },
    entries: () => live(state.getState()).filter(e => !isTombstone(e)),
    tombstone: (id) => { const e = id && raw(id); return isTombstone(e) ? e : null; },
    goneShas: () => goneShas(state.getState()), saveOk: state.saveOk, undo: state.undo,
    mutate: (fn, opts) => state.mutate(fn, opts),
    toast: (msg, o = {}) => { env.toasts.push({ msg, ...o }); return { close() {} }; },
    back: (p) => env.navs.push('back:' + p), navigate: (p, o) => env.navs.push(p + (o && o.replace ? ' (replace)' : '')),
    guard: (fn, msg) => { env.guard = typeof fn === 'function' ? fn : null; env.guardMsg = msg || null; },
    on: () => () => {}, sync: { status: () => ({ on: sync }) },
    clipBlob: async (sha) => ((await audio.getClip(sha)) || {}).blob || null,
  };
  env.main = new Element('main');
  env.sha = list[focus].sha256; env.list = list;
  env.page = render(env.main, { id: 'e', sub: 'clip', clip: env.sha }, ctx, { m4a, mobile, limits, Audio: FakeAudio, purgeEnabled: true });
  env.text = () => env.main.textContent;
  env.btn = (c) => byCls(env.main, c);
  env.act = (k) => byCls(env.main, 'ce-' + k);
  env.ready = () => until(() => env.act('keep') && byCls(env.main, 'ce-wave') && !byCls(env.main, 'ce-wave').hidden, '读取完');
  env.save = () => ev(env.btn('ce-save'), 'click');
  env.done = () => { if (env.page && env.page.cleanup) env.page.cleanup(); off(); d.restore(); };
  /** 把手：← →（Shift 1 秒） */
  env.key = (which, key, shiftKey = false) => ev(allCls(env.main, 'ce-handle').find(x => x.dataset.which === which), 'keydown', { key, shiftKey });
  return env;
}

test('打开：先读取，读好了画波形；只留 / 删掉选中的要先选一段（写着为什么）；±0.1 秒、把手的读屏文字；这一页里的撤销', async () => {
  const env = await setup();
  try {
    assert.ok(env.text().includes(t('cedit.loading')), '先说正在读取');
    assert.ok(env.btn('ce-save').disabled);
    await env.ready();
    assert.ok(env.text().includes('下雨了'));
    assert.ok(env.text().includes(fmtTenths(2)), '总长 0:02.0');
    const keepB = env.act('keep'), cutB = env.act('cut'), splitB = env.act('split'), mergeB = env.act('merge');
    assert.deepEqual([keepB.disabled, cutB.disabled, splitB.disabled, mergeB.disabled], [true, true, true, false]);
    assert.equal(keepB.sub.textContent, t('cedit.needSel'));
    assert.equal(splitB.sub.textContent, t('cedit.headPick'), '播放头在开头：说要先点一下波形');
    assert.equal(mergeB.sub.textContent, t('cedit.mergeNext'));
    // +0.1 开头：0:00.1；把手的读屏文字跟着变
    const nudge = all(env.main, el => cls(el, 'ce-nudge'));
    assert.equal(nudge[1].attrs['aria-label'], '开头往后 0.1 秒');
    await ev(nudge[1], 'click'); await ev(nudge[1], 'click'); await ev(nudge[1], 'click');
    const ha = allCls(env.main, 'ce-handle').find(x => x.dataset.which === 'a');
    assert.equal(ha.attrs['aria-valuetext'], '0:00.3');
    assert.equal(ha.attrs.role, 'slider');
    assert.equal(keepB.disabled, false);
    assert.equal(keepB.sub.textContent, t('cedit.keepHint'));
    // 结尾：Shift + ← 往前 1 秒
    await env.key('b', 'ArrowLeft', true);
    assert.equal(allCls(env.main, 'ce-handle').find(x => x.dataset.which === 'b').attrs['aria-valuetext'], '0:01.0');
    assert.ok(env.text().includes(t('cedit.selLen', { sec: '0.7' })));
    // 只留选中的 → 0.7 秒；撤销 → 回到 2 秒
    await ev(keepB, 'click');
    assert.ok(env.text().includes(fmtTenths(0.7)));
    assert.equal(env.btn('ce-save').disabled, false);
    const undo = env.btn('ce-undo');
    assert.equal(undo.attrs['aria-label'], '撤销「只留选中的」');
    await ev(undo, 'click');
    assert.ok(env.text().includes(fmtTenths(2)));
    assert.equal(env.btn('ce-save').disabled, true, '撤销回去：没改');
    assert.equal(undo.disabled, true);
    // 离开前问的是剪辑的那套话
    assert.deepEqual(env.guardMsg, { message: t('cedit.leave'), confirmLabel: t('cedit.leaveOk'), cancelLabel: t('cedit.leaveStay') });
    assert.equal(env.guard(), false);
  } finally { env.done(); }
});

test('把手：按下去不跳（手指按在竖条旁边）、拖多少挪多少；在把手旁边的波形上点一下 → 放播放头，选中的不变；两个把手叠在一起时按中点左边是开头、右边是结尾', async () => {
  const env = await setup();
  try {
    await env.ready();
    const wave = byCls(env.main, 'ce-wave');
    wave.getBoundingClientRect = () => ({ left: 0, top: 0, width: 348 });          // 24 + 300 + 24：2 秒 = 300px，0.1 秒 = 15px
    const H = (w) => allCls(env.main, 'ce-handle').find(x => x.dataset.which === w), val = (w) => H(w).attrs['aria-valuetext'];
    const xAt = (sec) => 24 + sec * 150;
    const press = async (node, x, { y = 60, to = x } = {}) => {
      await ev(node, 'pointerdown', { clientX: x, clientY: y, pointerId: 1, button: 0 });
      if (to !== x) await ev(node, 'pointermove', { clientX: to, clientY: y, pointerId: 1 });
      await ev(node, 'pointerup', { clientX: to, clientY: y, pointerId: 1 });
    };
    for (let i = 0; i < 5; i++) await env.key('a', 'ArrowRight');
    assert.equal(val('a'), '0:00.5');
    await press(H('a'), xAt(0.5) + 5);
    assert.equal(val('a'), '0:00.5', '按在竖条旁边 5px、没挪：不动');
    await press(H('a'), xAt(0.5) + 12, { y: 150 });
    assert.equal(val('a'), '0:00.5', '按在圆钮的边上（离竖条 12px）也不跳过去');
    await press(H('a'), xAt(0.5) + 12, { y: 150, to: xAt(0.5) + 12 + 30 });
    assert.equal(val('a'), '0:00.7', '往右拖 30px = 0.2 秒（不是先跳到手指那里）');
    // 把手旁边 15px 的波形上点一下：播放头过去，选中的不变
    await press(H('a'), xAt(0.7) + 15);
    assert.equal(val('a'), '0:00.7');
    assert.ok(env.text().includes('0:00.8 / 0:02.0'), env.text());
    // 结尾拉到最近（开头 + 0.1 秒）：两个点按区叠在一起。按在中点左边、往左拖 → 动的是开头
    await env.key('b', 'Home');
    assert.equal(val('b'), '0:00.8');
    const mid = (xAt(0.7) + xAt(0.8)) / 2;
    await press(H('b'), mid - 3, { to: mid - 3 - 45 });
    assert.deepEqual([val('a'), val('b')], ['0:00.4', '0:00.8'], '在上面的是结尾的把手，抓到的是开头');
    await env.key('a', 'End');
    assert.equal(val('a'), '0:00.7');
    const mid2 = (xAt(0.7) + xAt(0.8)) / 2;
    await press(H('a'), mid2 + 3, { to: mid2 + 3 + 60 });
    assert.deepEqual([val('a'), val('b')], ['0:00.7', '0:01.2'], '中点右边：结尾');
    await env.key('b', 'End');
    assert.equal(val('b'), '0:02.0');
    await env.key('b', 'ArrowDown');
    assert.equal(val('b'), '0:01.9', '↑ ↓ 也行');
  } finally { env.done(); }
});

test('播放头：波形能 Tab 到（slider），← → / Home / End 挪播放头、读屏念时间；放大对着播放头；离开头太近时「分成两段」说为什么', async () => {
  const env = await setup({ clips: async (audio) => [await wavClip(audio, 3, 14, { name: '长一点的' })] });
  try {
    await env.ready();
    const area = byCls(env.main, 'ce-wave-area');
    assert.deepEqual([area.attrs.role, area.attrs.tabindex], ['slider', '0']);
    await ev(area, 'keydown', { key: 'ArrowRight' });
    assert.equal(area.attrs['aria-valuetext'], '0:00.1');
    assert.equal(env.act('split').sub.textContent, t('cedit.headEdge'), '0.1 秒：离开头太近');
    await ev(area, 'keydown', { key: 'End' });
    assert.ok(env.text().includes('0:14.0 / 0:14.0'));
    for (let i = 0; i < 4; i++) await ev(area, 'keydown', { key: 'ArrowLeft', shiftKey: true });
    assert.equal(area.attrs['aria-valuetext'], '0:10.0');
    assert.equal(env.act('split').disabled, false);
    // 没选一段、刚挪过播放头：放大的 6 秒对着播放头（7–13 秒），两个把手都在外面
    await ev(env.btn('ce-zoom'), 'click');
    const H = (w) => allCls(env.main, 'ce-handle').find(x => x.dataset.which === w);
    assert.deepEqual([H('a').style.visibility, H('b').style.visibility], ['hidden', 'hidden']);
    await ev(area, 'keydown', { key: 'Home' });
    assert.equal(area.attrs['aria-valuetext'], '0:00.0');
    assert.equal(env.act('split').sub.textContent, t('cedit.headPick'));
  } finally { env.done(); }
});

test('焦点：点了「只留选中的」它就不能点了 → 焦点到正在用的把手（不掉到 <body>）；点录音那一排的另一段 → 焦点在那一段上', async () => {
  const env = await setup();
  try {
    await env.ready();
    await env.key('a', 'ArrowRight', true);
    const keepB = env.act('keep');
    keepB.focus();
    await ev(keepB, 'click');
    assert.equal(keepB.disabled, true);
    const ha = allCls(env.main, 'ce-handle').find(x => x.dataset.which === 'a');
    assert.equal(document.activeElement, ha);
    const chips = allCls(env.main, 'ce-chip');
    chips[1].focus();
    await ev(chips[1], 'click');
    await until(() => byCls(env.main, 'ce-name-t').textContent === '录音 2' && !env.act('merge').disabled, '第二段');
    const now = allCls(env.main, 'ce-chip');
    assert.equal(document.activeElement, now[1]);
    assert.equal(now[1].attrs['aria-pressed'], 'true');
  } finally { env.done(); }
});

test('录音那一排的名字和保存以后一样：没名字的按保存以后的位置叫「录音 n」', async () => {
  const env = await setup();
  try {
    await env.ready();
    const area = byCls(env.main, 'ce-wave-area'), wave = byCls(env.main, 'ce-wave');
    wave.getBoundingClientRect = () => ({ left: 0, top: 0, width: 348 });
    await ev(area, 'pointerdown', { clientX: 174, pointerId: 1 }); await ev(area, 'pointerup', { clientX: 174 });
    await ev(env.act('split'), 'click');
    const names = () => allCls(env.main, 'ce-chip-n').map(x => x.textContent);
    assert.deepEqual(names(), ['下雨了', '下雨了（2）', '录音 3']);
    await env.save();
    await until(() => env.navs.length, '存好');
    assert.deepEqual(raw('e').audio.map((a, i) => a.name || '录音 ' + (i + 1)), ['下雨了', '下雨了（2）', '录音 3']);
  } finally { env.done(); }
});

test('只留选中的 + 保存：新的 m4a 存进录音库、换进条目原来的位置（名字不变），原来的进「移除的录音」（剪辑前的原录音）；提示条能撤销；回详情页', async () => {
  const env = await setup();
  try {
    await env.ready();
    await env.key('a', 'ArrowRight'); await env.key('a', 'ArrowRight'); await env.key('a', 'ArrowRight'); await env.key('a', 'ArrowRight'); await env.key('a', 'ArrowRight');
    await env.key('b', 'ArrowLeft');
    await ev(env.act('keep'), 'click');
    assert.equal(env.guard(), true, '剪过没保存：离开先问');
    await env.save();
    await until(() => env.navs.length, '存好');
    assert.deepEqual(env.navs, ['back:/e/e']);
    const e = raw('e'), out = e.audio[0];
    assert.notEqual(out.sha256, env.list[0].sha256);
    assert.deepEqual([out.mime, out.name, out.durationSec, out.srcSha256], ['audio/mp4', '下雨了', 1.4, undefined]);
    assert.deepEqual(out.editedFrom, [{ sha256: env.list[0].sha256, from: 0.5, to: 1.9 }]);
    assert.equal(e.audio[1].sha256, env.list[1].sha256, '没剪的那段原样');
    const stored = await env.audio.getClip(out.sha256);
    assert.equal(stored.mime, 'audio/mp4');
    const meta = readMp4Meta(await stored.blob.arrayBuffer());
    assert.ok(Math.abs(meta.durationSec - 1.4) < 0.01, String(meta.durationSec));
    assert.deepEqual(e.removedAudio.map(x => [x.sha256, x.editedInto]), [[env.list[0].sha256, [out.sha256]]]);
    assert.deepEqual(removedClips(state.getState()).map(x => x.item.sha256), [env.list[0].sha256]);
    const tip = env.toasts.find(x => x.undo);
    assert.equal(tip.msg, t('cedit.saved'));
    assert.equal(env.guard(), false);
    assert.equal(state.undo(), t('cedit.saved'));
    assert.deepEqual(raw('e').audio.map(a => a.sha256), env.list.map(a => a.sha256), '撤销：原来的回来');
  } finally { env.done(); }
});

test('分成两段 → 两段（第二段「下雨了（2）」，开始时刻往后挪）；再合并回来 → 看作没改，保存不能点；删掉中间一段：播放头停在接缝', async () => {
  const start = Date.UTC(2026, 10, 3, 18, 58);
  const env = await setup({ clips: async (audio) => [await wavClip(audio, 3, 2, { name: '下雨了', startedAt: start })] });
  try {
    await env.ready();
    assert.equal(env.act('merge').sub.textContent, t('cedit.onlyOne'));
    // 播放头放到 1 秒（在波形上点一下：宽 348 = 24 + 300 + 24）
    const wave = byCls(env.main, 'ce-wave'), area = byCls(env.main, 'ce-wave-area');
    wave.getBoundingClientRect = () => ({ left: 0, width: 348 });
    await ev(area, 'pointerdown', { clientX: 174, pointerId: 1 }); await ev(area, 'pointerup', { clientX: 174 });
    assert.ok(env.text().includes('0:01.0 / 0:02.0'), env.text());
    assert.equal(env.act('split').disabled, false);
    await ev(env.act('split'), 'click');
    const chips = allCls(env.main, 'ce-chip');
    assert.equal(chips.length, 2);
    assert.ok(chips[0].textContent.includes('下雨了') && chips[1].textContent.includes('下雨了（2）'), chips.map(c => c.textContent).join(' | '));
    assert.ok(chips.every(c => c.textContent.includes(t('cedit.edited'))));
    assert.equal(env.btn('ce-save').disabled, false);
    // 合并回来：正好接得上 → 原来那段
    await ev(env.act('merge'), 'click');
    await until(() => allCls(env.main, 'ce-chip').length === 0, '合并完');
    assert.equal(env.btn('ce-save').disabled, true);
    assert.ok(env.text().includes('0:01.0 / 0:02.0'), '播放头在接缝上');
    // 再分开保存：两段新的
    await ev(env.act('split'), 'click');
    await env.save();
    await until(() => env.navs.length, '存好');
    const e = raw('e');
    assert.deepEqual(e.audio.map(a => [a.name, a.durationSec, a.startedAt]), [['下雨了', 1, start], ['下雨了（2）', 1, start + 1000]]);
    assert.deepEqual(e.removedAudio[0].editedInto, e.audio.map(a => a.sha256));
  } finally { env.done(); }
});

test('合并两段不同的录音：中间空 0.5 秒，一段新的（第一段的名字），两段原来的都进最近删除；编不了 m4a → 存 WAV，提示条说一声', async () => {
  const b = fakeBrowser();
  const env = await setup({ m4a: { ...b.opts, AudioEncoder: undefined } });
  try {
    await env.ready();
    await ev(env.act('merge'), 'click');
    await until(() => env.text().includes(fmtTenths(4)), '合并完：2 + 0.5 + 1.5 秒');
    await env.save();
    await until(() => env.navs.length, '存好');
    const e = raw('e');
    assert.equal(e.audio.length, 1);
    assert.deepEqual([e.audio[0].mime, e.audio[0].name, e.audio[0].durationSec], ['audio/wav', '下雨了', 4]);
    assert.deepEqual(e.removedAudio.map(x => x.sha256).sort(), env.list.map(a => a.sha256).sort());
    assert.equal(env.toasts.find(x => x.undo).msg, [t('cedit.saved'), t('cedit.savedWav', { n: 1 })].join('\n'));
  } finally { env.done(); }
});

test('解不开 / 不在这台设备上（没开同步）/ 太长（iPhone 的预算）：只说一句、只能取消；什么都没改', async () => {
  // 解不开：录音库里是坏文件
  let env = await setup({ clips: async (audio) => { const r = await audio.putClip(new Blob(['不是录音'], { type: 'audio/mp4' }), { mime: 'audio/mp4' }); return [{ sha256: r.sha256, mime: 'audio/mp4', bytes: 8, durationSec: 3, origName: '', addedAt: 1 }]; } });
  try {
    await quiet(() => until(() => env.text().includes(t('cedit.decodeFail')), '解不开'));
    assert.equal(byCls(env.main, 'ce-body').hidden, true);
    assert.equal(env.btn('ce-save').disabled, true);
  } finally { env.done(); }
  // 不在本机、没开同步
  env = await setup({ clips: async () => [{ sha256: 'f'.repeat(64), mime: 'audio/mp4', bytes: 8, durationSec: 3, origName: '', addedAt: 1 }] });
  try { await until(() => env.text().includes(t('cedit.offline')), '不在本机'); } finally { env.done(); }
  // 太长：按 iPhone 的预算、上限缩小（编的 2 秒录音也算太长）
  env = await setup({ mobile: true, limits: { maxSec: 1800, mobileBytes: 100000, desktopBytes: 1e9 } });
  try {
    await until(() => env.text().includes('这段录音太长'), '太长');
    assert.ok(env.text().includes('（0:02）'), env.text());
  } finally { env.done(); }
});

test('条目删除了 / 永久删除了 / 这段不在这条里：只说一句', async () => {
  let env = await setup({ entry: { deleted: true, deletedAt: 1000 } });
  try { assert.ok(env.text().includes(t('cedit.deleted'))); assert.equal(env.btn('ce-save'), undefined); } finally { env.done(); }
  env = await setup();
  try {
    env.page.cleanup();
    state.mutate(s => { s.data.entries.e = purgedRecord(deletedRecord(s.data.entries.e), deletedRecord(s.data.entries.e).updatedAt); });
    const main = new Element('main');
    render(main, { id: 'e', sub: 'clip', clip: env.sha }, env.ctx, {});
    assert.ok(main.textContent.includes(t('entry.purgedNote')));
    const other = new Element('main');
    render(other, { id: 'nope', sub: 'clip', clip: env.sha }, env.ctx, {});
    assert.ok(other.textContent.includes(t('common.notFound')));
    env.page = null;
  } finally { env.done(); }
});

test('打开着的时候这段被别的设备移走了：提示、不能保存；存到一半条目变了：不保存，刚存的新录音删掉，说一声', async () => {
  let env = await setup();
  try {
    await env.ready();
    await env.key('a', 'ArrowRight', true);
    await ev(env.act('keep'), 'click');
    state.mutate(s => { s.data.entries.e = { ...s.data.entries.e, audio: s.data.entries.e.audio.slice(1) }; });
    env.page.onChange({ source: 'remote' });
    assert.ok(env.text().includes(t('cedit.notHere')));
    assert.equal(env.btn('ce-save').disabled, true);
  } finally { env.done(); }
  env = await setup();
  try {
    await env.ready();
    await env.key('a', 'ArrowRight', true);
    await ev(env.act('keep'), 'click');
    const put = env.audio.putClip;
    env.audio.putClip = async (blob, o) => {
      const r = await put(blob, o);
      state.mutate(s => { s.data.entries.e = { ...s.data.entries.e, audio: s.data.entries.e.audio.slice(1) }; });   // 别的设备刚把原来那段移除了
      return r;
    };
    await env.save();
    await until(() => env.text().includes(t('cedit.changed')), '说一声');
    assert.equal(env.deletes.length, 1, '刚存的新录音删掉');
    assert.equal(await env.audio.getClip(env.deletes[0]), null);
    assert.deepEqual(raw('e').audio.map(a => a.sha256), [env.list[1].sha256], '条目是别的设备改的样子，这次的剪辑没换进去');
    assert.equal(raw('e').removedAudio[0].editedInto, undefined);
    assert.equal(env.navs.length, 0);
    assert.equal(env.toasts.some(x => x.undo), false);
  } finally { env.done(); }
});

test('试听：<audio> 放拼好的 WAV；「听选中的」放到结尾的把手就停、播放头回到开头的把手；切到后台就停', async () => {
  const env = await setup();
  try {
    await env.ready();
    await env.key('a', 'ArrowRight', true);
    await ev(env.btn('ce-playsel'), 'click');
    const a = FakeAudio.last;
    assert.ok(a.src.startsWith('blob:'), a.src);
    assert.equal(a.paused, false);
    assert.equal(a.muted, true, '要先定位：定位完再出声');
    for (const f of a.events.loadedmetadata || []) f();
    assert.equal(a.currentTime, 1);
    for (const f of a.events.seeked || []) f();
    assert.equal(a.muted, false);
    a.currentTime = 2.0;
    await new Promise(r => setTimeout(r, 40));
    assert.equal(a.paused, true, '到结尾的把手就停');
    assert.ok(env.text().includes('0:01.0 / 0:02.0'), '播放头回到开头的把手');
    await ev(env.btn('ce-play'), 'click');
    assert.equal(a.paused, false);
    document.visibilityState = 'hidden';
    await ev(document, 'visibilitychange');
    assert.equal(a.paused, true);
  } finally { env.done(); }
});

test('存不进录音库（空间满）：说一声、原来的没动；剪的表照旧，再点保存（两段都剪过：放掉的声音再解码一遍）就存好', async () => {
  const env = await setup();
  try {
    await env.ready();
    await env.key('a', 'ArrowRight', true);
    await ev(env.act('keep'), 'click');                                  // 第一段：只留 1–2 秒
    await ev(allCls(env.main, 'ce-chip')[1], 'click');                   // 换到第二段
    await until(() => byCls(env.main, 'ce-name-t').textContent === '录音 2' && !env.act('merge').disabled, '第二段');
    await env.key('b', 'ArrowLeft');
    await ev(env.act('keep'), 'click');                                  // 第二段：只留 0–1.4 秒
    const put = env.audio.putClip;
    let n = 0;
    env.audio.putClip = async (blob, o) => { if (++n === 2) throw new Error('QuotaExceededError（编的）'); return put(blob, o); };
    await quiet(() => env.save());
    await until(() => env.toasts.some(x => String(x.msg).startsWith('没存上：')), '说一声');
    await env.ready();
    assert.deepEqual(raw('e').audio.map(a => a.sha256), env.list.map(a => a.sha256), '原来的没动');
    assert.equal(env.deletes.length, 1, '这次已经存进去的那段删掉');
    assert.equal(env.btn('ce-save').disabled, false, '剪的表还在');
    env.audio.putClip = put;
    await env.save();
    await until(() => env.navs.length, '存好');
    assert.deepEqual(raw('e').audio.map(a => a.durationSec), [1, 1.4]);
    assert.deepEqual(raw('e').removedAudio.map(x => x.sha256).sort(), env.list.map(a => a.sha256).sort());
  } finally { env.done(); }
});
