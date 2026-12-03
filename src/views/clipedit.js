// 剪辑录音（#/e/<id>/clip/<sha>，views/entry.js 交过来；双栏时在右栏）：裁剪开头结尾（只留选中的）、删掉中间一段（删掉选中的，前后接上）、
// 分成两段（从播放头分开）、合并成一段（和下一段 / 上一段接起来）。打开时把整条梦话的录音都列进来（core/clipEdit.js 的 EDL），停在点进来的那段；
// 只解码看得见的那段（合并时再解码旁边那段），剪的时候只改那张表，有「撤销」（这一页里的，最多 50 步），什么都不写进数据。
// 「保存」：改了的每段拼好声音、编成 m4a（m4a.js，核对过的；编不了存 WAV），存进录音库，再一次 ctx.mutate 换进条目（core/clipOps.js 的 applyClipEdit）：
//   原来的录音进「最近删除 → 移除的录音」（30 天内能放回来），撤销就是平常的「撤销」。分成两段再合回来的看作没改，不重新编码。
//   存的时候条目刚在别的设备上改过（要换掉的录音不在了）→ 不保存、刚存的新录音删掉（别的条目用着的不删），说一声。
// 试听：<audio> 放拼好的 WAV（Web Audio 在 iPhone 静音键打开时没有声音），播放头跟着走；切到后台就停。
// 离开（取消、返回、换条目）时剪过还没保存：先问。App 中途被系统关掉：原来的录音没动，丢的只是这几下剪辑（不另存草稿）。
// 键盘（Mac）：空格 播放 / 暂停，⌘Z 撤销，⌘S 保存，Esc 取消；把手 ← → 0.1 秒（Shift 1 秒，Home / End 到头）；波形也能 Tab 到：← → 挪播放头。
// 点了的按钮因此不能点了、重画了录音那一排：焦点放到别的按钮上（不掉到 <body>，键盘照样能用）。
// deps（测试用）：decode(blob, sr) → Float32Array（不给就用 transcribe.js 的 decodeMono）、m4a：{ AudioEncoder, AudioData, OfflineAudioContext }（换掉浏览器的）、
//   mobile（按 iPhone 的内存预算）、purgeEnabled、Audio（试听用的 <audio>）、limits（clipEdit.js 的 LIMITS）。
import { h, icon } from '../ui/dom.js';
import { stopAll } from '../ui/player.js';
import { waveView } from '../ui/wave.js';
import {
  keep, cut, splitAt, join, lengthOf, sourcesOf, resolveItems, editPlan, renderItems, binsOf, peakDb, wantRate, pickWorkRate, maxFitSec,
  outputFields, MIN_OUT_SEC, MIN_SEL_SEC, NUDGE_SEC, BIN, HISTORY_MAX, LIMITS,
} from '../core/clipEdit.js';
import { applyClipEdit } from '../core/clipOps.js';
import { heavyTask, TARGETS, CONFIG_MS, decodeBudgetMs, wavFormat, MAX_UNKNOWN_BYTES } from '../core/importM4a.js';
import { pcmToM4a, pickConfig } from '../core/m4a.js';
import { decodeMono, isMobileDevice } from '../core/transcribe.js';
import { readAudioHeader } from '../core/mp4meta.js';
import { wavBlob } from '../core/nightDetect.js';
import { clipLabel, clipName } from '../core/clips.js';
import { claimShas } from '../core/store.js';
import { fmtDuration } from '../core/dates.js';
import { fmtBytes } from '../core/util.js';
import { PURGE_ENABLED } from '../core/purge.js';
import { probeDuration } from './entry.js';
import { t } from '../i18n.js';

const enc = encodeURIComponent;
const ZOOM_SEC = 6, ZOOM_MIN_SEC = 12;            // 放大：看 6 秒；12 秒以上的才有「放大」
/** 秒 → 0:03.2（一位小数） */
export function fmtTenths(sec) {
  const d = Math.max(0, Math.round((Number(sec) || 0) * 10)), m = Math.floor(d / 600), s = (d % 600) / 10;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}
/** p 和计时器比快：超时 → 抛 code 'timeout' */
function within(p, ms) {
  let timer = null;
  Promise.resolve(p).catch(() => {});
  return Promise.race([p, new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'timeout' })), ms); })]).finally(() => clearTimeout(timer));
}
const fail = (key, vars = {}) => Object.assign(new Error(key), { key, vars });
const nextFrame = (f) => (globalThis.requestAnimationFrame || ((g) => setTimeout(g, 16)))(f);
const dropFrame = (x) => (globalThis.cancelAnimationFrame || clearTimeout)(x);

export function render(main, params, ctx, deps = {}) {
  const id = params.id, focus = String(params.clip || '').toLowerCase();
  const purgeOn = deps.purgeEnabled ?? PURGE_ENABLED, mobile = deps.mobile ?? isMobileDevice(), limits = deps.limits || LIMITS;
  const pass = {};                                 // 换掉的浏览器接口（测试用），交给 m4a.js
  for (const k of ['AudioEncoder', 'AudioData', 'OfflineAudioContext']) if (deps.m4a && k in deps.m4a) pass[k] = deps.m4a[k];
  const AC = 'OfflineAudioContext' in pass ? pass.OfflineAudioContext : (globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext);
  const decode = deps.decode || ((blob, sr) => decodeMono(blob, { AC, sr }));
  const backTo = '/e/' + enc(id);
  const cancel = () => ctx.back(backTo);

  const navbar = (save) => h('header.navbar', null, h('button.back.text', { type: 'button', onclick: cancel }, t('common.cancel')),
    h('span.nb-title', null, t('cedit.title')), save || h('span'));
  /** 只有一句话（只能取消）：条目不在了、在最近删除里、这段不在这条里 */
  const only = (msg) => { main.replaceChildren(navbar(), h('div.page.ce', null, h('p.empty', null, msg))); };

  const e0 = ctx.entry(id);
  if (!e0) { only(t(ctx.tombstone && ctx.tombstone(id) ? 'entry.purgedNote' : 'common.notFound')); return; }
  if (e0.deleted) { only(t('cedit.deleted')); return; }
  if (!e0.audio.some(a => a.sha256 === focus)) { only(t('cedit.notHere')); return; }

  // ---------- 状态 ----------
  const order0 = e0.audio.map(a => a.sha256);
  let origs = new Map(e0.audio.map(a => [a.sha256, a]));              // 条目里现在的样子（改了名的跟着换）
  let outs = e0.audio.map(a => ({ items: [{ src: a.sha256, a: 0, b: null }] }));
  let cur = Math.max(0, order0.indexOf(focus));
  const srcs = new Map();                          // sha → { pcm, len, rate, ch, sec }
  let sr = null, encCfg, encAsked = null;
  let phase = 'loading', loadMsg = t('cedit.loading'), err = null, notHere = false, saving = null, saved = false, gone = false;
  let sel = { a: 0, b: 0 }, head = 0, active = 'a', zoomed = false, win = { a: 0, b: 1 };
  let touched = 'sel';                             // 最后动的是选中的（'sel'）还是播放头（'head'）：放大时对着它
  let hist = [], view = null;                      // view：当前输出拼好的 { key, pcm, bins, dbMax }

  const lenOf = (sha) => (srcs.has(sha) ? srcs.get(sha).len : null);      // 解码过就知道多长（保存时放掉了声音，长度还留着）
  const items = () => outs[cur].items;
  const curLen = () => lengthOf(items());
  const plan = () => editPlan(outs, order0, lenOf);
  const changed = () => plan().changed;
  ctx.guard(() => !saved && (changed() || !!saving), { message: t('cedit.leave'), confirmLabel: t('cedit.leaveOk'), cancelLabel: t('cedit.leaveStay') });

  // ---------- 读录音、解码 ----------
  /** 编码器能用的采样率（问一次）：24 kHz → 24000，只有 16 kHz → 16000，编不了 → null（存 WAV） */
  async function encoder() {
    if (encCfg !== undefined) return encCfg;
    if (!encAsked) encAsked = within(pickConfig(TARGETS, pass), CONFIG_MS).catch(() => null).then(c => (encCfg = c || null));
    return encAsked;
  }
  const local = async (sha) => { try { const r = await ctx.audio.getClip(sha); return (r && r.blob) || null; } catch (e) { return null; } };
  /** 录音文件头：采样率、声道数、时长（m4a 的 mp4 头 / WAV 的头）→ { rate, ch, sec } */
  async function headerOf(blob) {
    try {
      const { head, meta } = await readAudioHeader(blob);
      const wav = wavFormat(head, blob.size);
      return { rate: meta.sampleRate || (wav && wav.rate) || null, ch: meta.channels || (wav && wav.channels) || null, sec: meta.durationSec || (wav && wav.sec) || null };
    } catch (e) { return { rate: null, ch: null, sec: null }; }
  }
  /** 本机的、还没读过头的别的录音：只看头（决定采样率用：都是 16 kHz 的就按 16 kHz） */
  async function peekRates() {
    const out = [];
    for (const sha of order0) {
      if (srcs.has(sha)) { out.push(srcs.get(sha).rate); continue; }
      const b = await local(sha);
      out.push(b ? (await headerOf(b)).rate : null);
    }
    return out;
  }
  /** 这几段解码好（已经有的跳过）；出问题 → 抛 fail(key, vars)，不改别的 */
  async function load(shas) {
    for (const sha of shas) {
      if (srcs.has(sha) && srcs.get(sha).pcm) continue;
      if (gone) return;
      const clip = origs.get(sha) || {};
      let blob = await local(sha);
      if (!blob) {
        if (ctx.goneShas && ctx.goneShas().has(sha)) throw fail('cedit.missing');
        const on = !!(ctx.sync && ctx.sync.status && ctx.sync.status().on);
        if (!on) throw fail('cedit.offline');
        loadMsg = t('cedit.downloading'); paint();
        blob = await Promise.resolve(ctx.clipBlob(sha, clip.mime)).catch(() => null);
        if (!blob) throw fail(globalThis.navigator && navigator.onLine === false ? 'cedit.offline' : 'cedit.missing');
      }
      loadMsg = t('cedit.loading'); paint();
      const hd = await headerOf(blob);
      let sec = Number(clip.durationSec) > 0 ? Number(clip.durationSec) : hd.sec;
      if (!sec && !deps.decode) sec = await probeDuration(blob);
      if (!sec && blob.size > MAX_UNKNOWN_BYTES) throw fail('cedit.tooLong', { dur: fmtBytes(blob.size), max: fmtDuration(maxFitSec({ mobile, limits })) });
      const others = [...srcs.values()].filter(s => s.pcm).map(s => ({ sec: s.sec, ch: 1 }));
      const me = { sec: sec || 0, ch: hd.ch || 2 };
      if (sr == null) {
        const enc = await encoder();
        const want = wantRate([hd.rate, ...(await peekRates())], enc ? enc.sr : null);
        const r = pickWorkRate([...others, me], { want, mobile, limits });
        if (r === 'long') throw fail('cedit.tooLong', { dur: fmtDuration(sec), max: fmtDuration(maxFitSec({ mobile, limits })) });
        sr = r;
      } else if (pickWorkRate([...others, me], { want: sr, mobile, limits }) !== sr) {
        throw fail('cedit.tooLong', { dur: fmtDuration(sec), max: fmtDuration(maxFitSec({ mobile, limits })) });
      }
      if (!deps.decode && !AC) throw fail('cedit.unsupported');
      let pcm;
      try { pcm = await heavyTask(() => within(Promise.resolve(decode(blob, sr)), decodeBudgetMs(sec))); }
      catch (e) { throw fail(e && e.code === 'unsupported' ? 'cedit.unsupported' : 'cedit.decodeFail'); }
      if (!pcm || !pcm.length) throw fail('cedit.decodeFail');
      const real = pcm.length / sr;
      if (pickWorkRate([...others, { sec: real, ch: 1 }], { want: sr, mobile, limits }) !== sr) {
        pcm = null;
        throw fail('cedit.tooLong', { dur: fmtDuration(real), max: fmtDuration(maxFitSec({ mobile, limits })) });
      }
      srcs.set(sha, { pcm, len: pcm.length, rate: hd.rate, ch: 1, sec: real });
      outs = outs.map(o => ({ items: resolveItems(o.items, s => (s === sha ? pcm.length : null)) }));
    }
  }
  const loaded = (shas) => shas.every(s => srcs.get(s) && srcs.get(s).pcm);
  /** 打开、切换、出错以后：把当前这段要的都解码好，拼出来。切换时解不了（太长、解不开）就留在原来那段，说一声 */
  async function show(index, { reset = true } = {}) {
    const need = sourcesOf(outs[index].items), first = !view;
    if (!loaded(need)) { phase = 'loading'; paint(); }
    try { await load(need); }
    catch (e) {
      if (gone) return false;
      const msg = e.key ? t(e.key, e.vars) : t('cedit.decodeFail');
      if (first) { phase = 'error'; err = msg; }
      else { phase = 'ready'; ctx.toast(msg, { ms: 8000 }); }
      paint();
      return false;
    }
    if (gone) return false;
    cur = index;
    rebuild();
    if (reset) { sel = { a: 0, b: curLen() }; head = 0; zoomed = false; }
    phase = 'ready';
    paint();
    return true;
  }
  /** 当前输出拼成 Int16（试听、波形都用它），表没变就不重拼 */
  function rebuild() {
    const key = JSON.stringify(items());
    if (view && view.key === key) return;
    const pcm = renderItems(items(), s => srcs.get(s).pcm, sr), bins = binsOf(pcm, BIN);
    view = { key, pcm, bins, dbMax: peakDb(bins) };
    dropWav();
  }

  // ---------- 剪 ----------
  const minOut = () => Math.round(MIN_OUT_SEC * sr), minSel = () => Math.round(MIN_SEL_SEC * sr);
  const selWhole = () => sel.a <= 0 && sel.b >= curLen();
  const hasAudio = (list) => list.some(it => it.gap == null);
  function snap(label) {
    hist.push({ outs: JSON.parse(JSON.stringify(outs)), cur, sel: { ...sel }, head, label });
    if (hist.length > HISTORY_MAX) hist.shift();
  }
  const neighbour = () => (outs.length < 2 ? -1 : cur < outs.length - 1 ? cur + 1 : cur - 1);
  /** 合并要的内存：已经解码的 + 旁边那段还没解码的（按条目里写的时长） */
  function mergeFits() {
    const n = neighbour();
    if (n < 0) return false;
    const list = [...srcs.values()].filter(s => s.pcm).map(s => ({ sec: s.sec, ch: 1 }));
    for (const sha of sourcesOf(outs[n].items)) if (!(srcs.get(sha) && srcs.get(sha).pcm)) list.push({ sec: Number((origs.get(sha) || {}).durationSec) || 0, ch: 1 });
    return pickWorkRate(list, { want: sr, mobile, limits }) === sr;
  }
  /** 每个按钮能不能点、不能的话为什么 → { keep, cut, split, merge }：null = 能点，不然是说明的键 */
  function why() {
    if (phase !== 'ready' || notHere) return { keep: 'x', cut: 'x', split: 'x', merge: 'x' };
    const L = curLen(), n = sel.b - sel.a;
    const keepR = selWhole() ? 'cedit.needSel' : n < minOut() || !hasAudio(keep(items(), sel.a, sel.b)) ? 'cedit.tooShort' : null;
    const cutR = selWhole() ? 'cedit.needSel' : L - n < minOut() || !hasAudio(cut(items(), sel.a, sel.b)) ? 'cedit.tooShort' : null;
    const parts = splitAt(items(), head);
    const splitR = head <= 0 || head >= L ? 'cedit.headPick' : head < minOut() || L - head < minOut() || !parts.every(hasAudio) ? 'cedit.headEdge' : null;
    const mergeR = outs.length < 2 ? 'cedit.onlyOne' : !mergeFits() ? 'cedit.mergeTooLong' : null;
    return { keep: keepR, cut: cutR, split: splitR, merge: mergeR };
  }
  function doKeep() {
    if (why().keep) return;
    snap(t('cedit.keep'));
    outs[cur] = { items: keep(items(), sel.a, sel.b) };
    after({ head: 0 });
  }
  function doCut() {
    if (why().cut) return;
    snap(t('cedit.cut'));
    const at = sel.a;
    outs[cur] = { items: cut(items(), sel.a, sel.b) };
    after({ head: Math.min(at, curLen()) });
  }
  function doSplit() {
    if (why().split) return;
    snap(t('cedit.split'));
    const [l, r] = splitAt(items(), head);
    outs.splice(cur, 1, { items: l }, { items: r });
    after({ head: 0 });
  }
  async function doMerge() {
    if (why().merge) return;
    pause();
    const n = neighbour(), lo = Math.min(cur, n), hi = Math.max(cur, n);
    if (!loaded(sourcesOf(outs[n].items))) { phase = 'loading'; loadMsg = t('cedit.loading'); paint(); }
    try { await load(sourcesOf(outs[n].items)); }
    catch (e) { if (gone) return; phase = 'ready'; ctx.toast(e.key ? t(e.key, e.vars) : t('cedit.decodeFail'), { ms: 8000 }); paint(); return; }
    if (gone) return;
    phase = 'ready';
    snap(t('cedit.merge'));
    const A = outs[lo].items, joined = join(A, outs[hi].items, sr);
    outs.splice(lo, 2, { items: joined });
    cur = lo;
    after({ head: lengthOf(A) });
  }
  function after({ head: h0 }) {
    pause();
    rebuild();
    sel = { a: 0, b: curLen() }; head = Math.max(0, Math.min(h0, curLen())); zoomed = false;
    paint();
  }
  function undoStep() {
    if (phase !== 'ready' || !hist.length) return;
    const s = hist.pop();
    pause();
    outs = s.outs; cur = s.cur;
    rebuild();
    sel = s.sel; head = s.head; zoomed = false;
    paint();
  }

  // ---------- 把手、播放头、放大 ----------
  const clampSel = (which, x) => {
    const L = curLen(), m = Math.min(minSel(), L);
    if (which === 'a') sel = { a: Math.max(0, Math.min(Math.round(x), sel.b - m)), b: sel.b };
    else sel = { a: sel.a, b: Math.min(L, Math.max(Math.round(x), sel.a + m)) };
  };
  /** 放大的那 6 秒：对着播放头（刚点过波形、还没选一段）或者正在拖的那个把手 */
  function centre() {
    const L = curLen(), w = Math.round(ZOOM_SEC * sr), c = touched === 'head' || selWhole() ? head : active === 'a' ? sel.a : sel.b;
    const a = Math.max(0, Math.min(L - w, c - (w >> 1)));
    win = { a, b: Math.min(L, a + w) };
  }
  function onHandle(which, x, phaseOf) {
    if (phase !== 'ready') return;
    active = which; clampSel(which, x);
    if (phaseOf !== 'tap') touched = 'sel';
    if (phaseOf === 'end' && zoomed) centre();
    paintLive();
  }
  function nudge(which, sec) {
    if (phase !== 'ready') return;
    active = which; touched = 'sel'; clampSel(which, (which === 'a' ? sel.a : sel.b) + Math.round(sec * sr));
    if (zoomed) centre();
    paintLive();
  }
  function seek(x) {
    if (phase !== 'ready') return;
    touched = 'head';
    head = Math.max(0, Math.min(curLen(), Math.round(x)));
    if (playing && audio) { const until = playing.until; play(head, until != null && head < until ? until : null); return; }
    paintLive();
  }
  function pan(delta, w0) {
    if (!zoomed) return;
    const L = curLen(), w = w0.b - w0.a, a = Math.max(0, Math.min(L - w, w0.a + delta));
    win = { a, b: a + w };
    paintLive();
  }
  function toggleZoom() {
    if (phase !== 'ready' || curLen() < ZOOM_MIN_SEC * sr) return;
    zoomed = !zoomed;
    if (zoomed) centre();
    paint();
  }

  // ---------- 试听（<audio> 放拼好的 WAV） ----------
  let audio = null, wavUrl = null, wavKey = null, playing = null, raf = 0;
  function dropWav() { if (wavUrl) { try { URL.revokeObjectURL(wavUrl); } catch (e) { /* 没关系 */ } } wavUrl = null; wavKey = null; }
  function ensureWav() {
    if (wavKey === view.key && wavUrl) return false;
    dropWav();
    wavUrl = URL.createObjectURL(wavBlob([view.pcm], view.pcm.length, sr)); wavKey = view.key;
    return true;
  }
  /** 从 from（样本）放到 until（样本，null = 到结尾）；until 给了就停在那里、播放头回到 from。要在点按里调用（iOS） */
  function play(from, until = null) {
    if (phase !== 'ready' || !view) return;
    stopAll();
    const Ctor = deps.Audio || globalThis.Audio;
    if (!Ctor) return;
    if (!audio) {
      audio = new Ctor();
      audio.preload = 'auto';
      audio.addEventListener('ended', () => { if (playing) { const back = playing.back; playing = null; if (back != null) head = back; else head = curLen(); paint(); } });
      audio.addEventListener('pause', () => { if (playing && !audio.ended && !playing.seeking) { playing = null; paint(); } });
    }
    const at = from / sr, fresh = ensureWav();
    playing = { until, back: until != null ? from : null, seeking: false };
    if (fresh || audio.src !== wavUrl) {
      audio.src = wavUrl;
      if (at > 0.001) {
        // iOS：换了 src 以后要等 loadedmetadata 才能定位；定位完再出声，开头不会先响一下
        audio.muted = true; playing.seeking = true;
        const meta = () => { audio.removeEventListener('loadedmetadata', meta); try { audio.currentTime = at; } catch (e) { /* 还不能定位 */ } };
        const done = () => { audio.removeEventListener('seeked', done); audio.muted = false; if (playing) playing.seeking = false; };
        audio.addEventListener('loadedmetadata', meta); audio.addEventListener('seeked', done);
      } else audio.muted = false;
    } else { try { audio.currentTime = at; } catch (e) { /* 没关系 */ } audio.muted = false; }
    const p = audio.play();
    if (p && p.catch) p.catch(() => { playing = null; paint(); });
    head = from;
    loop();
    paint();
  }
  function pause() {
    if (raf) dropFrame(raf);
    raf = 0;
    if (audio && playing) { const p = playing; playing = null; try { audio.pause(); } catch (e) { /* 没关系 */ } if (p.back != null) head = p.back; }
  }
  function loop() {
    if (raf || !playing) return;
    const step = () => {
      raf = 0;
      if (!playing || !audio || gone) return;
      if (!playing.seeking) {
        const x = Math.round((audio.currentTime || 0) * sr);
        if (playing.until != null && x >= playing.until) { pause(); paint(); return; }
        head = Math.min(curLen(), x);
        paintLive();
      }
      raf = nextFrame(step);
    };
    raf = nextFrame(step);
  }
  function togglePlay() { if (playing && playing.until == null) { pause(); paint(); } else play(head >= curLen() - 1 ? 0 : head); }
  function playSel() { if (playing && playing.until != null) { pause(); paint(); } else play(sel.a, sel.b); }

  // ---------- 保存 ----------
  async function save() {
    if (saving || phase !== 'ready' || notHere || !changed()) return;
    pause();
    const e = ctx.entry(id);
    if (!e || e.deleted) { phase = 'error'; err = t(e ? 'cedit.deleted' : 'cedit.changed'); paint(); return; }
    origs = new Map(e.audio.map(a => [a.sha256, a]));
    const p = plan(), tz = e.tz || null;
    if (outs.some((o, i) => !p.same[i] && sourcesOf(o.items).some(s => !origs.has(s))) || p.dropped.some(s => !origs.has(s))) { notHere = true; paint(); return; }
    const touched = new Set([...outs.flatMap((o, i) => (p.same[i] ? [] : sourcesOf(o.items))), ...p.dropped]);
    const taken = e.audio.filter(a => !touched.has(a.sha256)).map(clipName);
    const fields = outputFields(outs, { same: p.same, origs, sr, tz, part: (name, n) => t('clip.partName', { name, n }), taken });
    const todo = outs.map((o, i) => (p.same[i] ? null : i)).filter(i => i != null);
    // 要拼的来源都得在内存里（上次没存成、放掉了声音的：再解码一遍）
    const need = [...new Set(todo.flatMap(i => sourcesOf(outs[i].items)))];
    if (!loaded(need)) {
      phase = 'loading'; paint();
      try { await load(need); }
      catch (x) { if (gone) return; phase = 'ready'; ctx.toast(x.key ? t(x.key, x.vars) : t('cedit.decodeFail'), { ms: 8000 }); paint(); return; }
      if (gone) return;
      phase = 'ready';
    }
    saving = { i: 0, n: todo.length }; paint();
    // 先拼好所有要存的，再放掉解码出来的来源和试听的 WAV，然后一段段编码（排在导入的同一队里）
    let pcms;
    try { pcms = outs.map((o, i) => (p.same[i] ? null : renderItems(o.items, s => srcs.get(s).pcm, sr))); }
    catch (x) { saving = null; ctx.toast(t('cedit.saveFail', { msg: (x && x.message) || String(x) }), { ms: 10000 }); paint(); return; }
    for (const s of srcs.values()) s.pcm = null;
    view = null; dropWav();
    const enc = await encoder(), bitrate = (TARGETS.find(x => x.sr === sr) || { bitrate: sr >= 24000 ? 48000 : 32000 }).bitrate;
    const stored = [], items = new Map();
    let wav = 0;
    const undoStored = async () => {
      const claimed = claimShas(ctx.state);
      for (const sha of stored) if (!claimed.has(sha)) { try { await ctx.audio.deleteClip(sha); } catch (x) { /* 下次清理 */ } }
    };
    try {
      for (const [k, i] of todo.entries()) {
        if (gone) break;
        saving = { i: k + 1, n: todo.length }; paint();
        const f = fields[i], pcm = pcms[i];
        let blob = enc ? await heavyTask(() => pcmToM4a(pcm, { ...pass, sr, bitrate, createdAt: f.startedAt ?? null })) : null;
        if (!blob) { blob = wavBlob([pcm], pcm.length, sr); wav++; }
        const mime = blob.type === 'audio/wav' ? 'audio/wav' : 'audio/mp4';
        const r = await ctx.audio.putClip(blob, { mime });
        stored.push(r.sha256);
        items.set(i, { sha256: r.sha256, mime: r.mime || mime, bytes: r.bytes ?? blob.size, ...f, addedAt: Date.now() });
        pcms[i] = null;
      }
    } catch (x) {
      pcms = null;
      await undoStored();
      if (gone) return;
      saving = null;
      ctx.toast(t('cedit.saveFail', { msg: (x && x.message) || String(x) }), { ms: 10000 });
      await show(cur, { reset: false });                // 声音已经放掉了：再解码一遍（长度不变，剪的表照旧）
      return;
    }
    pcms = null;
    if (gone) { await undoStored(); return; }
    const planOuts = outs.map((o, i) => {
      const uses = sourcesOf(o.items), anchor = (o.items.find(it => it.gap == null) || {}).src;
      return p.same[i] ? { changed: false, sha: o.items[0].src, uses, anchor } : { changed: true, sha: items.get(i).sha256, item: items.get(i), uses, anchor };
    });
    const label = [t(purgeOn ? 'cedit.saved' : 'cedit.savedKeep'), wav ? t('cedit.savedWav', { n: wav }) : null].filter(Boolean).join('\n');
    let r;
    try { r = ctx.mutate(s => applyClipEdit(s, { entryId: id, outs: planOuts, dropped: p.dropped }, Date.now()), { undoLabel: label }); }
    catch (x) { r = { ok: false, why: 'error', error: x }; }
    if (!r || !r.ok) {
      await undoStored();
      saving = null; phase = 'error';
      err = r && r.why === 'gone' ? t(ctx.entry(id) ? 'cedit.deleted' : 'entry.purgedNote') : r && r.why === 'error' ? t('cedit.saveFail', { msg: (r.error && r.error.message) || String(r.error) }) : t('cedit.changed');
      paint();
      return;
    }
    saved = true; saving = null;
    ctx.back(backTo);
  }

  // ---------- 画 ----------
  const saveBtn = h('button.tb-btn.ce-save', { type: 'button', onclick: () => save() }, t('common.save'));
  const banner = h('p.ce-banner', { role: 'status', hidden: true });
  const strip = h('div.ce-strip', { role: 'group', hidden: true });
  const nameEl = h('b.ce-name-t'), totalEl = h('span.ce-total');
  const nameLine = h('p.ce-name', null, nameEl, ' ', totalEl);
  const wave = waveView({ labels: { wave: t('cedit.wave'), a: t('cedit.handleStart'), b: t('cedit.handleEnd') }, fmt: fmtTenths,
    onSeek: seek, onHandle, onNudge: nudge, onPan: pan, onHeadNudge: (sec) => seek(head + (Number.isFinite(sec) ? Math.round(sec * sr) : sec)) });
  const waveMsg = h('div.ce-wave-msg', { role: 'status' });
  const waveBox = h('div.ce-wave-box', null, wave.el, waveMsg);
  const nudgeBtn = (which, dir) => h('button.btn.small.ce-nudge', { type: 'button', 'aria-label': t(dir < 0 ? 'cedit.nudgeBack' : 'cedit.nudgeFwd', { which: t(which === 'a' ? 'cedit.start' : 'cedit.end') }),
    onclick: () => nudge(which, dir * NUDGE_SEC) }, dir < 0 ? '−0.1' : '+0.1');
  const startT = h('span.ce-tv'), endT = h('span.ce-tv'), selT = h('p.ce-sel');
  const nudges = [nudgeBtn('a', -1), nudgeBtn('a', 1), nudgeBtn('b', -1), nudgeBtn('b', 1)];
  const times = h('div.ce-times', null,
    h('div.ce-tcol', null, h('span.ce-tl', null, t('cedit.start'), ' ', startT), h('span.ce-tbtns', null, nudges[0], nudges[1])),
    h('div.ce-tcol', null, h('span.ce-tl', null, t('cedit.end'), ' ', endT), h('span.ce-tbtns', null, nudges[2], nudges[3])));
  const playBtn = h('button.btn.soft.ce-play', { type: 'button', onclick: togglePlay });
  const selBtn = h('button.btn.ce-playsel', { type: 'button', onclick: playSel });
  const clock = h('span.ce-clock', { role: 'timer' });
  const zoomBtn = h('button.btn.small.ghost.ce-zoom', { type: 'button', onclick: toggleZoom });
  const transport = h('div.ce-transport', null, playBtn, selBtn, clock, zoomBtn);
  const act = (cls, ic, labelKey, run) => {
    const sub = h('small.ce-act-sub');
    const b = h('button.ce-act.' + cls, { type: 'button', onclick: run }, icon(ic), h('span.ce-act-t', null, t(labelKey)), sub);
    b.sub = sub;
    return b;
  };
  const acts = { keep: act('ce-keep', 'scissors', 'cedit.keep', doKeep), cut: act('ce-cut', 'trash', 'cedit.cut', doCut),
    split: act('ce-split', 'split', 'cedit.split', doSplit), merge: act('ce-merge', 'join', 'cedit.merge', () => doMerge()) };
  const grid = h('div.ce-acts', null, acts.keep, acts.cut, acts.split, acts.merge);
  const undoBtn = h('button.btn.small.ghost.ce-undo', { type: 'button', onclick: undoStep }, icon('undo'), t('cedit.undo'));
  const note = h('p.ce-note', null, t(purgeOn ? 'cedit.note' : 'cedit.noteKeep'));
  const body = h('div.ce-body', null, strip, nameLine, waveBox, times, selT, transport, grid, h('div.ce-undo-row', null, undoBtn), note);
  main.replaceChildren(navbar(saveBtn), h('div.page.ce', null, banner, body));

  /** 每段输出的名字（保存以后会叫的名字）和时长 */
  function outLabels() {
    const p = plan();
    const fs = sr ? outputFields(outs, { same: p.same, origs, sr, part: (name, n) => t('clip.partName', { name, n }) }) : outs.map(() => null);
    return outs.map((o, i) => {
      const first = (o.items.find(it => it.gap == null) || {}).src, orig = origs.get(first) || {};
      // 没名字的叫「录音 n」：n 按保存以后在这条里的位置（和详情页上一样），不是原来的位置
      const name = p.same[i] ? clipLabel(orig, i, (n) => t('clip.fallback', { n })) : (fs[i] && (fs[i].name || clipName(fs[i]))) || t('clip.fallback', { n: i + 1 });
      const known = o.items.every(it => it.gap != null || it.b != null);
      const sec = known ? lengthOf(o.items) / sr : Number(orig.durationSec) || null;
      return { name, sec, edited: !p.same[i] };
    });
  }
  function paintStrip(labels) {
    strip.hidden = outs.length < 2;
    if (strip.hidden) { strip.replaceChildren(); return; }
    strip.replaceChildren(...labels.map((x, i) => h('button.ce-chip', { type: 'button', 'aria-pressed': String(i === cur), disabled: phase !== 'ready' && i !== cur,
      onclick: () => { if (i !== cur && phase === 'ready') { pause(); show(i); } } },
      h('span.ce-chip-n', null, x.name), x.sec != null ? h('span.ce-chip-d', null, ' · ' + fmtDuration(x.sec)) : null,
      x.edited ? h('span.tag.ce-chip-tag', null, t('cedit.edited')) : null)));
  }
  /** 拖把手、放的时候：只更新时间和波形（不重画别的） */
  function paintLive() {
    if (phase !== 'ready' || !view) return;
    const L = curLen();
    startT.textContent = fmtTenths(sel.a / sr); endT.textContent = fmtTenths(sel.b / sr);
    selT.textContent = t('cedit.selLen', { sec: ((sel.b - sel.a) / sr).toFixed(1) });
    clock.textContent = fmtTenths(head / sr) + ' / ' + fmtTenths(L / sr);
    if (!zoomed) win = { a: 0, b: Math.max(1, L) };
    wave.update({ bins: view.bins, bin: BIN, len: L, sr, sel, head, active, win, dbMax: view.dbMax, zoomed });
    const w = why();
    keepFocus(() => { for (const k of Object.keys(acts)) paintAct(k, w[k]); });      // 放着放着播放头到了头、「分成两段」不能点了：焦点也不丢
  }
  function paintAct(k, reason) {
    const b = acts[k], hint = { keep: 'cedit.keepHint', cut: 'cedit.cutHint', split: 'cedit.splitHint', merge: neighbour() > cur ? 'cedit.mergeNext' : 'cedit.mergePrev' }[k];
    b.disabled = !!reason;
    b.sub.textContent = t(reason && reason !== 'x' ? reason : hint);
  }
  /** 画的时候焦点在这一页上、画完它不能点了或者不在了（点了「只留选中的」它就不能点了；录音那一排每次重画）：
   *  放到录音那一排的当前这一段 / 正在用的把手 / 撤销 / 播放上（不滚动），不掉到 <body>（键盘就不管用了） */
  function keepFocus(fn) {
    const doc = globalThis.document, fe = doc && doc.activeElement;
    const mine = !!fe && fe !== doc.body && typeof main.contains === 'function' && main.contains(fe), inStrip = mine && strip.contains(fe);
    fn();
    if (!mine) return;
    const now = doc.activeElement;
    if (now === fe && !fe.disabled && main.contains(fe)) return;
    const ok = (el) => !!el && !el.disabled && !el.hidden && !(el.style && el.style.visibility === 'hidden') && main.contains(el);
    const to = [inStrip ? strip.children[cur] : null, phase === 'ready' ? wave.handleEl(active) : null, undoBtn, playBtn].find(ok);
    if (to && to.focus) to.focus({ preventScroll: true });
  }
  function paint() { keepFocus(paintNow); }
  function paintNow() {
    if (gone) return;
    const ready = phase === 'ready' && !!view, busy = !!saving;
    banner.hidden = !notHere && phase !== 'error';
    banner.textContent = notHere ? t('cedit.notHere') : phase === 'error' ? err || '' : '';
    saveBtn.disabled = !ready || busy || notHere || !changed();
    saveBtn.textContent = busy ? t('cedit.saving', saving) : t('common.save');
    body.hidden = phase === 'error';
    const labels = outLabels();
    paintStrip(labels);
    const x = labels[cur] || {};
    nameEl.textContent = x.name || '';
    totalEl.textContent = x.sec != null ? fmtTenths(x.sec) : '';
    wave.el.hidden = !ready;
    waveMsg.hidden = ready;
    waveMsg.className = 'ce-wave-msg' + (phase === 'loading' || busy ? ' loading' : '');
    const msg = busy ? t('cedit.saving', saving) : phase === 'loading' ? loadMsg : '';
    waveMsg.replaceChildren(...(msg ? [h('span', null, msg)] : []));
    for (const el of [...nudges, playBtn, selBtn, zoomBtn, undoBtn]) el.disabled = !ready || busy;
    undoBtn.disabled = !ready || busy || !hist.length;
    undoBtn.setAttribute('aria-label', hist.length ? t('cedit.undoLabel', { op: hist[hist.length - 1].label }) : t('cedit.undo'));
    const pl = !!playing && playing.until == null, ps = !!playing && playing.until != null;
    playBtn.replaceChildren(icon(pl ? 'pause' : 'play'), h('span', null, t(pl ? 'cedit.pause' : 'cedit.play')));
    selBtn.replaceChildren(icon(ps ? 'pause' : 'play'), h('span', null, ps ? t('cedit.pause') : t('cedit.playSel')));
    zoomBtn.hidden = !ready || curLen() < ZOOM_MIN_SEC * sr;
    zoomBtn.replaceChildren(icon('zoom'), h('span', null, t(zoomed ? 'cedit.zoomOut' : 'cedit.zoomIn')));
    zoomBtn.setAttribute('aria-pressed', String(zoomed));
    if (ready) paintLive();
    else { startT.textContent = endT.textContent = '—'; selT.textContent = ''; clock.textContent = ''; for (const k of Object.keys(acts)) paintAct(k, 'x'); }
  }

  // ---------- 键盘、后台 ----------
  const onKey = (e) => {
    if (document.querySelector && document.querySelector('dialog[open]')) return;
    const tag = e.target && e.target.tagName;
    if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); save(); }
    else if ((e.metaKey || e.ctrlKey) && (e.key === 'z' || e.key === 'Z') && !e.shiftKey) { e.preventDefault(); undoStep(); }
    else if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); cancel(); }
    else if (e.key === ' ' && tag !== 'BUTTON' && tag !== 'INPUT' && tag !== 'TEXTAREA') { e.preventDefault(); togglePlay(); }
  };
  main.addEventListener('keydown', onKey);
  const onHide = () => { if (document.visibilityState === 'hidden') { pause(); paint(); } };
  document.addEventListener('visibilitychange', onHide);
  if (ctx.on) ctx.on('theme', () => paint());       // 波形的颜色画的时候才取（夜里自动换成深色也要重画）

  paint();
  show(cur);

  return {
    // 数据变了（同步、别的页面）：这条删除了 / 永久删除了 → 说一句；剪到的录音不在这条里了 → 提示、不能保存；改了名的跟着换
    onChange: () => {
      if (saved || gone || saving) return;
      const e = ctx.entry(id);
      if (!e) { phase = 'error'; err = t(ctx.tombstone && ctx.tombstone(id) ? 'entry.purgedNote' : 'common.notFound'); pause(); paint(); return; }
      if (e.deleted) { phase = 'error'; err = t('cedit.deleted'); pause(); paint(); return; }
      origs = new Map([...origs, ...e.audio.map(a => [a.sha256, a])]);
      const have = new Set(e.audio.map(a => a.sha256)), p = plan();
      const need = [...outs.flatMap((o, i) => (p.same[i] ? [] : sourcesOf(o.items))), ...p.dropped, ...sourcesOf(items())];
      notHere = need.some(s => !have.has(s));
      paint();
    },
    cleanup: () => {
      gone = true;
      pause();
      if (audio) { try { audio.removeAttribute('src'); audio.load(); } catch (e) { /* 没关系 */ } }
      dropWav();
      wave.destroy();
      main.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onHide);
      for (const s of srcs.values()) s.pcm = null;
      view = null;
    },
  };
}

