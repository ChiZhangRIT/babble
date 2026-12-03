// 剪辑录音的计算部分（纯函数，没有 DOM；剪辑页 views/clipedit.js 用）：裁剪开头结尾、删掉中间一段、分成两段、合并成一段。
// 剪辑页打开时把整条梦话的录音列成「输出」：每段输出是一串「来源的范围」（EDL：{ src: sha256, a, b } 或者 { gap: n } 一段静音，
// a、b 是来源里的第几个样本，按这次的工作采样率 sr；b = null 是「到结尾」，解码以后才知道多长）。剪的时候只改这张表，不动声音；
// 「保存」时才按表把声音拼出来（renderItems）、编成 m4a（m4a.js，编不了存 WAV）、存成新的录音，原来的进「最近删除」（core/clipOps.js 的 applyClipEdit）。
//   接缝：删掉中间一段（两个不相连的范围接在一起）→ 以接缝为中心 20 ms 等功率交叉淡化，左边接着往后读 10 ms、右边往前多读 10 ms（来源外面的算 0），
//         所以长度一个样本不少，输出和来源的位置一直对得上；挨着静音的一边 10 ms 线性淡入淡出；从中间开始 / 在中间结束的输出头尾各 5 ms 淡入淡出
//         （录音本来的开头、结尾不动）。合并两段不同的录音中间空 0.5 秒；分成两段再合并回来正好是原来那段（看作没改，不重新编码）。
//   波形：每 256 个样本取最大的绝对值（binsOf），按分贝画（dbHeight：梦话很小声，线性的画出来是一条平线）。
//   内存（pickWorkRate）：解出来的来源 Float32（4 字节）+ 当前输出拼好的 Int16（2 字节，也是试听的 WAV）≈ 每个样本 6 字节；多声道解码时还要多
//         （声道数 + 1）× 4 字节。iPhone / iPad 预算 128 MiB、Mac 768 MiB，最长 30 分钟：iPhone 上单声道 24 kHz 约 15 分钟、16 kHz 约 23 分钟。
//         都是 16 kHz 的（床头模式留下的）就按 16 kHz，不往上采样。
//   新录音的字段（outputFields）：名字、开始时刻、时长、从哪来（editedFrom）；草稿里转出的字跟着新录音走（remapParts）。
// import 时什么都不做。
import { MAX_SEC } from './importM4a.js';
import { clipName, ownName } from './clips.js';
import { localParts } from './dates.js';
import { str } from './util.js';

export const XFADE_SEC = 0.02;           // 接缝的交叉淡化（以接缝为中心，两边各一半）
export const EDGE_FADE_SEC = 0.005;      // 从中间开始、在中间结束的输出：头尾淡入淡出
export const GAP_FADE_SEC = 0.01;        // 挨着静音的一边
export const GAP_SEC = 0.5;              // 合并两段不同的录音：中间空这么多
export const MIN_OUT_SEC = 0.3;          // 剪完最短留这么多
export const MIN_SEL_SEC = 0.1;          // 两个把手最近隔这么多
export const NUDGE_SEC = 0.1;            // 「−0.1」「+0.1」、← →
export const BIN = 256;                  // 波形：每这么多个样本一个峰值
export const HISTORY_MAX = 50;           // 剪辑页里的「撤销」最多记这么多步
const MiB = 1024 * 1024;
/** 内存预算：mobile = iPhone / iPad（transcribe.js 的 isMobileDevice）；maxSec 同导入转 m4a 的上限 */
export const LIMITS = Object.freeze({ maxSec: MAX_SEC, mobileBytes: 128 * MiB, desktopBytes: 768 * MiB });
export const UNKNOWN_RATE = 48000, UNKNOWN_CH = 2;     // 读不出采样率、声道数：按 48 kHz 立体声算（宁可多算）

// ---------- EDL ----------
const isGap = (it) => it && it.gap != null;
export const itemLen = (it) => (isGap(it) ? it.gap : it.b - it.a);
export const lengthOf = (items) => items.reduce((n, it) => n + itemLen(it), 0);
/** 输出里用到的来源（按出现的先后，不重复） */
export const sourcesOf = (items) => [...new Set(items.filter(it => !isGap(it)).map(it => it.src))];
/** b = null（到结尾）换成来源的长度：lenOf(sha) → 样本数 */
export const resolveItems = (items, lenOf) => items.map(it => (isGap(it) || it.b != null ? it : { ...it, b: lenOf(it.src) }));

/** 整理：相邻、正好接得上的同一来源并成一段（x.b === y.a），相邻的静音并成一段，空的去掉 */
export function coalesce(items) {
  const out = [];
  for (const it of items) {
    if (!it || !(itemLen(it) > 0)) continue;
    const last = out[out.length - 1];
    if (last && isGap(it) && isGap(last)) { out[out.length - 1] = { gap: last.gap + it.gap }; continue; }
    if (last && !isGap(it) && !isGap(last) && last.src === it.src && last.b === it.a) { out[out.length - 1] = { src: it.src, a: last.a, b: it.b }; continue; }
    out.push(isGap(it) ? { gap: it.gap } : { src: it.src, a: it.a, b: it.b });
  }
  return out;
}
/** 输出里 [x, y) 这一段（输出的样本位置） */
export function sliceItems(items, x, y) {
  const out = [];
  let at = 0;
  for (const it of items) {
    const s = at, e = (at += itemLen(it));
    const a = Math.max(x, s), b = Math.min(y, e);
    if (a >= b) continue;
    out.push(isGap(it) ? { gap: b - a } : { src: it.src, a: it.a + (a - s), b: it.a + (b - s) });
  }
  return coalesce(out);
}
/** 只留选中的（裁掉开头和结尾） */
export const keep = (items, x, y) => sliceItems(items, x, y);
/** 删掉选中的，前后接上 */
export const cut = (items, x, y) => coalesce([...sliceItems(items, 0, x), ...sliceItems(items, y, Infinity)]);
/** 从 p 分成两段 → [前, 后] */
export const splitAt = (items, p) => [sliceItems(items, 0, p), sliceItems(items, p, Infinity)];
/** 合并：A 的结尾和 B 的开头正好接得上（分开过的再合回来）→ 直接接上；不然中间空 0.5 秒 */
export function join(A, B, sr) {
  const l = A[A.length - 1], f = B[0];
  if (l && f && !isGap(l) && !isGap(f) && l.src === f.src && l.b === f.a) return coalesce([...A, ...B]);
  return coalesce([...A, { gap: Math.round(GAP_SEC * sr) }, ...B]);
}
/** 一段输出是不是整段原来的录音：只有一个范围、从头到尾（b = null 也算到尾）。还要别的输出都没用到它才算没改（unchangedOuts） */
export function isWhole(items, lenOf) {
  if (items.length !== 1 || isGap(items[0])) return false;
  const it = items[0];
  return it.a === 0 && (it.b == null || it.b === lenOf(it.src));
}
/** 每段输出是不是「没改」：整段原来的录音，而且别的输出都没用到那段（分成两段的两半都算改了）。→ boolean[] */
export function unchangedOuts(outs, lenOf) {
  const uses = new Map();
  for (const o of outs) for (const s of sourcesOf(o.items)) uses.set(s, (uses.get(s) || 0) + 1);
  return outs.map(o => isWhole(o.items, lenOf) && uses.get(o.items[0].src) === 1);
}
/** 剪辑以后：要新存的输出、没有输出再用到的原来的录音（合并以后又整段删掉的那段）。originals：打开时条目里的录音 sha 顺序 */
export function editPlan(outs, originals, lenOf) {
  const same = unchangedOuts(outs, lenOf), used = new Set(outs.flatMap(o => sourcesOf(o.items)));
  const dropped = originals.filter(s => !used.has(s));
  return { same, dropped, changed: same.some(x => !x) || dropped.length > 0 };
}

// ---------- 拼声音 ----------
/** -1…1 → Int16（和 loudness.js 的 encodeWav 一样：负的乘 32768、正的乘 32767，四舍五入，超出的截掉） */
const q16 = (v) => { const s = v > 1 ? 1 : v < -1 ? -1 : v === v ? v : 0; return s < 0 ? Math.round(s * 32768) : Math.round(s * 32767); };
/**
 * 按 EDL 拼出声音 → Int16Array（长度正好是各段加起来）。pcmOf(sha) → 那段来源的 Float32Array（-1…1，sr 的单声道）
 * 接缝、静音两边、头尾的淡入淡出见文件开头。淡化最长只到那一段的一半：很短的一段两头的淡化不会叠在一起
 */
export function renderItems(items, pcmOf, sr) {
  const out = new Int16Array(lengthOf(items));
  const H = Math.max(1, Math.round(XFADE_SEC * sr / 2)), E = Math.round(EDGE_FADE_SEC * sr), G = Math.round(GAP_FADE_SEC * sr);
  const offs = [];
  let at = 0;
  for (const it of items) { offs.push(at); at += itemLen(it); }
  items.forEach((it, i) => {
    if (isGap(it)) return;                     // 静音：本来就是 0
    const x = pcmOf(it.src), len = it.b - it.a, o = offs[i], prev = items[i - 1], next = items[i + 1];
    let fi = !prev ? (it.a > 0 ? E : 0) : isGap(prev) ? G : 0;
    let fo = !next ? (it.b < x.length ? E : 0) : isGap(next) ? G : 0;
    fi = Math.min(fi, len >> 1); fo = Math.min(fo, len >> 1);
    for (let j = 0; j < len; j++) {
      const k = it.a + j;
      let v = k >= 0 && k < x.length ? x[k] : 0;
      if (j < fi) v *= (j + 0.5) / fi;
      if (j >= len - fo) v *= (len - j - 0.5) / fo;
      out[o + j] = q16(v);
    }
  });
  // 不相连的两个范围接在一起：以接缝为中心交叉淡化（左边淡出时接着读它后面的、右边淡入时先读它前面的；来源外面的算 0）
  for (let i = 1; i < items.length; i++) {
    const L = items[i - 1], R = items[i];
    if (isGap(L) || isGap(R)) continue;
    const xl = pcmOf(L.src), xr = pcmOf(R.src), s = offs[i];
    const h = Math.min(H, (L.b - L.a) >> 1, (R.b - R.a) >> 1);
    if (h < 1) continue;
    for (let k = -h; k < h; k++) {
      const t = ((k + h + 0.5) / (2 * h)) * (Math.PI / 2);
      const li = L.b + k, ri = R.a + k;
      const lv = li >= 0 && li < xl.length ? xl[li] : 0, rv = ri >= 0 && ri < xr.length ? xr[ri] : 0;
      out[s + k] = q16(lv * Math.cos(t) + rv * Math.sin(t));
    }
  }
  return out;
}

// ---------- 波形 ----------
/** 每 bin 个样本的最大绝对值（0…1）→ Float32Array */
export function binsOf(pcm, bin = BIN) {
  const n = Math.ceil(pcm.length / bin), out = new Float32Array(n), k = pcm instanceof Int16Array ? 1 / 32768 : 1;
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (let j = i * bin, e = Math.min(pcm.length, j + bin); j < e; j++) { const v = pcm[j] < 0 ? -pcm[j] : pcm[j]; if (v > m) m = v; }
    out[i] = m * k;
  }
  return out;
}
export const DB_RANGE = 54;              // 最响的往下 54 dB 画到底
const dbOf = (v) => 20 * Math.log10(v + 1e-9);
/** 这段里最响的 bin 的分贝（全是 0 → −180 左右） */
export const peakDb = (bins) => { let m = 0; for (const v of bins) if (v > m) m = v; return dbOf(m); };
/** 条的高度 0…1：1 + (dB − 最响的 dB) / 54，夹在 0…1 */
export const dbHeight = (peak, dbMax) => Math.max(0, Math.min(1, 1 + (dbOf(peak) - dbMax) / DB_RANGE));

// ---------- 采样率和内存 ----------
/**
 * 这次剪辑按多少采样率解码：来源都知道、都不超过 16 kHz（床头模式留下的）→ 16 kHz，不然 24 kHz；编码器只支持 16 kHz → 16 kHz。
 * rates：来源的采样率（不知道的给 null，按 48 kHz 算）；encSr：编码器能用的采样率（importM4a 的 TARGETS 里 pickConfig 出来的；编不了 → null，存 WAV）
 */
export function wantRate(rates, encSr = 24000) {
  const known = rates.map(r => (Number(r) > 0 ? Number(r) : UNKNOWN_RATE));
  const want = known.length && known.every(r => r <= 16000) ? 16000 : 24000;
  return encSr === 16000 ? 16000 : want;
}
/** 解码这些来源（{ sec, ch }）大概要多少字节：每个样本 6 字节（来源 Float32 + 拼好的 Int16），加上多声道解码时最大的那一份临时的（声道数 + 1）× 4 字节 */
export function estBytes(srcs, sr) {
  let sum = 0, peak = 0;
  for (const s of srcs) {
    const n = (Number(s.sec) || 0) * sr, ch = Number(s.ch) || UNKNOWN_CH;
    sum += n * 6;
    if (ch > 1) peak = Math.max(peak, n * 4 * (ch + 1));
  }
  return sum + peak;
}
export const budgetOf = (mobile, limits = LIMITS) => (mobile ? limits.mobileBytes : limits.desktopBytes);
/**
 * 最后用的采样率：want 放得下 → want；放不下而 want 比 16 kHz 高、16 kHz 放得下 → 16000；都放不下、有一段超过 30 分钟 → 'long'
 * @param {Array<{ sec: number, ch?: number }>} srcs
 */
export function pickWorkRate(srcs, { want = 24000, mobile = false, limits = LIMITS } = {}) {
  if (srcs.some(s => (Number(s.sec) || 0) > limits.maxSec)) return 'long';
  const budget = budgetOf(mobile, limits);
  if (estBytes(srcs, want) <= budget) return want;
  if (want > 16000 && estBytes(srcs, 16000) <= budget) return 16000;
  return 'long';
}
/** 这台设备上最长能剪多长（单声道、16 kHz 放得下的，秒；不超过 30 分钟）：「太长」那句话里说 */
export const maxFitSec = ({ mobile = false, limits = LIMITS } = {}) => Math.min(limits.maxSec, Math.floor(budgetOf(mobile, limits) / (16000 * 6)));

// ---------- 新录音的字段 ----------
const round1 = (x) => Math.round(x * 10) / 10, round3 = (x) => Math.round(x * 1000) / 1000;
const PART_TAIL = /\s*(?:（\d+）|\(\d+\))$/;
/** 「名字（2）」「名字 (2)」→「名字」 */
export const partBase = (name) => str(name).replace(PART_TAIL, '').trim();
const hhmm = (ms, tz) => { const p = Number.isFinite(ms) ? localParts(ms, tz || undefined) : null; return p ? p.time : null; };
/** 床头模式留下的录音：名字就是它开始的时刻（HH:MM，那一晚的时区，nightKeep.js 起的） */
export const nightNamed = (clip, tz) => !!clip && typeof clip.name === 'string' && Number.isFinite(clip.startedAt) && clip.name.trim() === hhmm(clip.startedAt, tz);

/**
 * 剪好的每段输出（要新存的）的字段：{ name?, origName, startedAt?, durationSec, editedFrom } | null（没改的）
 *   只用到一段录音 X 的：第一段名字和 X 一样（name、origName 照抄，显示的名字不变）；X 分出来的第 k 段（k ≥ 2）叫「X（k）」（X 的名字去掉结尾的（n）；
 *     k 从 2 起、和别的录音重名就往后挪）；X 没名字（也没有原文件名）的不起名字（按位置叫「录音 n」）。
 *   合并的（用到几段）：名字是第一段的名字（重名就加（k）），origName 空着。
 *   床头模式起名的（名字 = 开始的时刻）：每段都按自己的开始时刻重新起。
 *   startedAt = 第一个范围那段的 startedAt + 那个范围从第几秒开始（那段没有就没有）；durationSec 按样本数；editedFrom：每个范围的 { sha256, from, to }（秒，三位小数）
 * @param {Array<{ items }>} outs  所有输出（按顺序）
 * @param {{ same: boolean[], origs: Map<string, object>, sr: number, tz?: string|null, part?: (base: string, n: number) => string, taken?: string[] }} o
 *   same：哪些没改（unchangedOuts）；origs：sha → 条目里现在的那一项；part：「名字（2）」怎么写（页面按语言给）；taken：留下的录音（没改的、剪辑页不知道的）的显示名
 */
export function outputFields(outs, { same, origs, sr, tz = null, part = (b, n) => `${b}（${n}）`, taken = [] }) {
  const used = new Set(taken.map(x => str(x).trim()).filter(Boolean)), kth = new Map();
  const unique = (name) => {
    const base = partBase(name) || name;
    if (!used.has(name)) return name;
    for (let n = 2; ; n++) { const x = part(base, n); if (!used.has(x)) return x; }
  };
  return outs.map((o, i) => {
    if (same[i]) return null;
    const ranges = o.items.filter(it => !isGap(it)), first = ranges[0], srcs = sourcesOf(o.items);
    const X = (first && origs.get(first.src)) || {};
    const f = { origName: srcs.length === 1 ? str(X.origName) : '', durationSec: round1(lengthOf(o.items) / sr),
      editedFrom: ranges.map(r => ({ sha256: r.src, from: round3(r.a / sr), to: round3(r.b / sr) })) };
    if (first && Number.isFinite(X.startedAt)) f.startedAt = X.startedAt + Math.round(1000 * first.a / sr);
    let name = null;
    if (nightNamed(X, tz) && f.startedAt != null) name = unique(hhmm(f.startedAt, tz));
    else if (srcs.length === 1) {
      const k = (kth.get(first.src) || 0) + 1;
      kth.set(first.src, k);
      const own = clipName(X);
      if (k === 1 && own && !used.has(own)) name = ownName(X) || null;           // 第一段：名字不变（只有原文件名的照样不起名字）
      else if (own) { const base = partBase(own) || own; let n = 2; while (used.has(part(base, n))) n++; name = part(base, n); }
      if (k === 1 && own && !name && !used.has(own)) used.add(own);
    } else {
      const own = clipName(X);
      if (own) name = unique(own);
    }
    if (name) { f.name = name; used.add(name); }
    return f;
  });
}

const okPart = (p) => !!p && typeof p.sha256 === 'string' && typeof p.text === 'string';
const joinParts = (parts) => parts.map(p => p.text).join('\n\n');       // 和 transcribe.js 拼草稿的写法一样
/**
 * 草稿里每段录音转出的字（draft.parts）跟着剪好的录音走：只剪了一段的换成新录音的 sha；分成两段的给第一段；合并的几段的字接成一段（空一行）。
 * 原来那段放进「最近删除」、30 天后永久删除时，草稿里它的字就会被去掉（store.js normalizeEntry）：所以要换过来。
 * 按新的录音顺序排；草稿没改过（text 就是各段拼起来的）就重新拼，改过的一个字不动。没有 parts → 原样
 * @param {object|null} draft
 * @param {{ outs: Array<{ changed: boolean, sha: string, uses: string[] }>, order: string[] }} plan  order：剪完以后条目里录音的 sha 顺序
 */
export function remapParts(draft, { outs, order }) {
  if (!draft || !Array.isArray(draft.parts)) return draft;
  const valid = draft.parts.filter(okPart), untouched = draft.text === joinParts(valid);
  const owner = new Map();                       // 来源 → 用到它的第一段（改过的）输出
  outs.forEach((o, i) => { if (o.changed) for (const s of o.uses) if (!owner.has(s)) owner.set(s, i); });
  const bySha = new Map(valid.map(p => [p.sha256, p]));
  let parts = draft.parts.filter(p => !(okPart(p) && owner.has(p.sha256)));
  outs.forEach((o, i) => {
    if (!o.changed) return;
    const mine = o.uses.filter(s => owner.get(s) === i && bySha.has(s)).map(s => bySha.get(s));
    if (mine.length) parts.push({ ...mine[0], sha256: o.sha, text: mine.map(p => p.text).join('\n\n') });
  });
  const idx = (s) => { const k = order.indexOf(s); return k < 0 ? Infinity : k; };
  parts = parts.map((p, k) => [p, k]).sort((x, y) => (idx(okPart(x[0]) ? x[0].sha256 : '') - idx(okPart(y[0]) ? y[0].sha256 : '')) || x[1] - y[1]).map(x => x[0]);
  const out = { ...draft, parts };
  if (untouched) out.text = joinParts(parts.filter(okPart));
  return out;
}
