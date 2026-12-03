// 梦话详情（#/e/<id>）：日期、时间来源、录音（每段下面可以「转成文字（草稿）」）、草稿、对话气泡（原话一个字不改）、那天的背景、「整理好了」。
// 气泡：NN 在左（浅玫瑰底 + 头像表情），我在右（卡片底）；只有表情的反应画成大表情；旁白居中；空行是分段；
// 引号里是说的话（楷体），引号外是动作 / 环境（普通字体、小一点、淡一点）；整行都是动作的画成浅浅的「动作」气泡（sayNodes，列表卡片也用）。
// 「👰🏻‍♀️：」后面跟着录音的地方画成「🎙 录音」小标签，点了滚到播放器。
// 每段录音上面是它的名字（clips.js 的显示名），点了改名（renameClipSheet，编辑页也用）；右边的 ⋯（clipMenu，编辑页也用）：剪辑…（#/e/<id>/clip/<sha>，
//   views/clipedit.js）、移到另一条梦话…（openMove：同一天、前后几天、最近的、搜索）、单独成一条（splitOff：新的一条待整理）、改名字。
//   移动马上就改（core/clipOps.js 的 moveClip），提示条上能撤销（undoMove）；这条移完就空了（没有录音也没有字）先问要不要一起删掉，
//   删掉了就换到那条（不停在已经删除的这条上），撤销时再换回来。
//   正在转文字的那段不能剪辑、移动（转完的字要写回这一段）；只有这一段、又没写字的不能单独成一条（就是一模一样的一条）。
// 自己管更新（返回 onChange）：数据变了原地重画、保留滚动；删除后正在离开时不重画。
// 已删除的（从「最近删除」点进来）只读地看一眼原话、听一下录音，能恢复；core/purge.js 的 PURGE_ENABLED 开着时（现在开着；deps.purgeEnabled 测试用）
// 还能在这里永久删除（同「最近删除」的确认框，删了回「最近删除」）、看到还剩几天。永久删除了的（墓碑）只说一句「已经永久删除」。
// deps.player（测试用）换掉已删除那条的播放器；deps.m4a（测试用）：导入的录音转 m4a 时 importM4a 的选项。
// 也导出给别的页面用的：readClipFiles（选来的录音文件 → 转成 m4a → 存进本机录音库）、chatView、sayNodes、clipCaption、renameClipSheet、clipMenu、openMove、splitOff。
// #/e/<id>/history（params.sub === 'history'）是修改记录页，在 views/history.js；#/e/<id>/clip/<sha>（params.sub === 'clip'）是剪辑录音，在 views/clipedit.js。
import { h, icon, copyText, download } from '../ui/dom.js';
import { audioPlayer } from '../ui/player.js';
import { clipTranscriber, draftView } from '../ui/stt.js';
import { fmtEntryDate, fmtDate, fmtTime, fmtYear, fmtInstant, fmtDuration, localParts, systemTz } from '../core/dates.js';
import { parseDialogue, firstNNLine, segments, isDescOnly, previewLines } from '../core/dialogue.js';
import { highlight } from '../core/search.js';
import { clipLabel, clipFileStem, ownName, origBase, renameClip, CLIP_NAME_MAX } from '../core/clips.js';
import { readAudioHeader } from '../core/mp4meta.js';
import { mimeForFile, baseMime, extForMime } from '../core/audioStore.js';
import { importM4a, wavDurationSec, keptKey } from '../core/importM4a.js';
import { sha256Hex } from '../core/sha256.js';
import { clipKeys, hiddenMove, audioHolders } from '../core/store.js';
import { moveClip, undoMove, moveTargets, leavesEmpty, canSplitOff, splitOffFields } from '../core/clipOps.js';
import { job as sttJob, isRunning as sttRunning } from '../core/transcribe.js';
import { entryLabel } from './record.js';
import { render as renderClipEdit } from './clipedit.js';
import { splitExt, sanitizeFileName } from '../core/util.js';
import { t } from '../i18n.js';
import { render as renderHistory, lastEditedLine, fmtAgo } from './history.js';
import { deletionBy } from '../core/history.js';
import { byLabel } from './device.js';
import { askPurge, leftText } from './deleted.js';
import { PURGE_ENABLED } from '../core/purge.js';

/** 同一行里日期和时间之间：中文空格（11月4日 凌晨2:58），英文逗号（Nov 4, 2:58 AM） */
const daySep = lang => (lang === 'en' ? ', ' : ' ');

export const AUDIO_ACCEPT = '.m4a,audio/mp4,audio/x-m4a,audio/*';
const AUDIO_EXT = new Set(['m4a', 'mp4', 'aac', 'caf', 'wav', 'webm', 'ogg', 'opus', 'mp3']);
const enc = encodeURIComponent;

// ---------- 对话气泡 ----------

/** 连续同一个人说的行并成一组（头像只画一次）→ [{ type:'run', who, items }, { type:'narration' }, { type:'gap' }] */
export function chatRuns(blocks) {
  const out = [];
  for (const b of blocks) {
    const last = out[out.length - 1];
    if (b.type === 'line' && last && last.type === 'run' && last.who === b.who) last.items.push(b);
    else out.push(b.type === 'line' ? { type: 'run', who: b.who, items: [b] } : b);
  }
  return out;
}

/**
 * 一行原话 → 节点（原文一个字不改，只是分段换字体）：引号里说的话 span.say（楷体），引号外的动作 / 环境 span.desc。
 * q：搜索词，命中的地方包上 <mark>（可以跨过说的话和动作的分界）
 */
export function sayNodes(content, q = '') {
  const s = String(content ?? '');
  const marks = q && String(q).trim() ? highlight(s, q) : null;
  let at = 0;
  return segments(s).map(g => {
    const a = at, b = (at += g.text.length);
    return h(g.kind === 'speech' ? 'span.say' : 'span.desc', null, marks ? cutMarks(marks, a, b) : g.text);
  });
}
/** highlight() 的结果里 [a, b) 这一段 → 文字和 <mark> */
function cutMarks(marks, a, b) {
  const out = [];
  let at = 0;
  for (const m of marks) {
    const x = Math.max(a, at), y = Math.min(b, at + m.text.length);
    if (x < y) { const piece = m.text.slice(x - at, y - at); out.push(m.hit ? h('mark', null, piece) : piece); }
    at += m.text.length;
    if (at >= b) break;
  }
  return out;
}

/**
 * 把原话画成聊天气泡
 * @param {string} text
 * @param {object} speakers   settings.speakers
 * @param {{ onCue?: () => void, hasAudio?: boolean }} [o]
 */
export function chatView(text, speakers, { onCue = null, hasAudio = false } = {}) {
  const names = { nn: speakers.nn.name || 'NN', me: speakers.me.name || t('edit.me') };
  let cues = 0;                                    // 第 k 个「录音」标签对应第 k 段录音（备忘录里就是这个顺序）
  return h('div.chat', null, chatRuns(parseDialogue(text, speakers)).map(r => {
    if (r.type === 'gap') return h('div.chat-gap', { 'aria-hidden': 'true' });
    if (r.type === 'narration') return h('p.chat-narr', null, sayNodes(r.content));
    const who = h('span.sr-only', null, names[r.who] + '：');
    return h('div.run.run-' + r.who, null,
      h('span.av', { 'aria-hidden': 'true', title: names[r.who] }, speakers[r.who].emoji),
      h('div.run-body', null, r.items.map(b => {
        if (b.audioCue) {
          const k = cues++;
          return h('button.cue', { type: 'button', disabled: !hasAudio, title: hasAudio ? null : t('entry.cueNone'), onclick: () => onCue && onCue(k) },
            who.cloneNode(true), icon('mic'), t('entry.cue'));
        }
        if (b.reactionOnly) return h('p.react', null, who.cloneNode(true), b.content);
        return h('p.bubble' + (isDescOnly(b.content) ? '.act' : ''), null, who.cloneNode(true), sayNodes(b.content));   // .act：整行都是动作
      })));
  }));
}

// ---------- 录音文件 ----------

/** 读录音时长：mp4 头里没有（比如分片录音）时用 <audio> 读一下；读不到 → null */
export function probeDuration(blob, ms = 4000) {
  return new Promise(resolve => {
    let a = null, url = null, done = false;
    const fin = (v) => {
      if (done) return;
      done = true; clearTimeout(timer);
      if (a) { a.removeAttribute('src'); try { a.load(); } catch (e) { /* 已释放 */ } }
      if (url) URL.revokeObjectURL(url);
      resolve(Number.isFinite(v) && v > 0 ? v : null);
    };
    const timer = setTimeout(() => fin(null), ms);
    try {
      a = new Audio(); a.preload = 'metadata';
      a.onloadedmetadata = () => fin(a.duration); a.onerror = () => fin(null);
      url = URL.createObjectURL(blob); a.src = url;
    } catch (e) { fin(null); }
  });
}

/**
 * 选来的录音文件 → 转成 m4a（core/importM4a.js：已经是 m4a 的原样；转不了的按原来的格式存）→ 存进本机录音库（同一段只存一份）→ [{ clip, createdAt }]
 * clip 是条目 audio 里的一项（转成 m4a 的带原文件的 srcSha256，origName 是原文件名）；createdAt 是原文件头里的录音时间（Date | null）。
 * m4a 的 creation_time：原文件里的录音时间，没有就是文件修改时间。时长先从文件头、WAV 的头、<audio> 读（超过 30 分钟的不去解码），转成了的按解码出来的。
 * o.have（Set，可选）：这条里已有的录音（clipKeys）：原文件或者转出来的 m4a 对得上的不再转、不再存，文件名放进 o.dups；存下的也加进去。
 * 不能用的文件、没转成 m4a 的写成一句句提示：给了 o.notes 就放进去（调用方和别的一起说），不然自己弹。转的时候先弹一句「正在转成 m4a…」
 * o.stop（可选）：返回 true 就不再存（编辑页：转的时候确认了离开、不要这些修改）——还没存的不存、后面的不读
 * o.m4a：importM4a 的选项（测试用）
 */
export async function readClipFiles(files, ctx, { have = null, dups = null, notes: into = null, stop = null, m4a } = {}) {
  const out = [], notes = [];
  const stopped = () => !!stop && !!stop();
  let busy = null;
  for (const f of files) {
    if (stopped()) break;
    const [, ext] = splitExt(f.name);
    if (ext === 'qta') { notes.push(t('entry.qta', { name: f.name })); continue; }
    if (!AUDIO_EXT.has(ext) && !/^audio\//.test(f.type || '')) { notes.push(t('entry.notAudio', { name: f.name })); continue; }
    try {
      const mime = mimeForFile(f);
      const { head: header, meta, aac } = await readAudioHeader(f);
      const src = await sha256Hex(f);
      if (have && have.has(src)) { if (dups) dups.push(f.name); continue; }        // 已经在这条里：不转、不存
      const blob = f.slice(0, f.size, mime);
      const head = meta.durationSec || wavDurationSec(header, f.size);
      const known = head || await probeDuration(blob);     // 转之前就知道多长：超过 30 分钟的不去解码（iPhone 上内存）
      if (!aac && !busy && !stopped()) busy = ctx.toast(t('entry.converting'), { ms: 120000 });
      const r = await importM4a({ blob, mime, sha256: src, aac, durationSec: known, createdAt: meta.createdAt || f.lastModified || null }, m4a);
      if (stopped()) break;
      if (r.converted && have && have.has(r.sha256)) { if (dups) dups.push(f.name); continue; }
      const saved = await ctx.audio.putClip(r.blob, { mime: r.mime });
      const dur = r.converted ? r.durationSec : known;
      const clip = { sha256: saved.sha256, ...(r.converted ? { srcSha256: r.srcSha256 } : {}), mime: saved.mime || r.mime, bytes: saved.bytes ?? r.bytes,
        durationSec: dur ? Math.round(dur * 10) / 10 : null, origName: f.name, addedAt: Date.now() };
      if (have) for (const k of clipKeys(clip)) have.add(k);
      const kept = keptKey(r);
      if (kept) notes.push(t('entry.' + kept, { name: f.name }));
      out.push({ clip, createdAt: meta.createdAt || null });
    } catch (e) { notes.push(t('entry.audioFail', { name: f.name, msg: (e && e.message) || String(e) })); }
  }
  if (busy && typeof busy.close === 'function') busy.close();
  if (into) into.push(...notes);
  else if (notes.length) ctx.toast(notes.join('\n'), { ms: 9000 });
  return out;
}

// ---------- 分享 ----------
const QUOTES = /[“”‘’「」『』"'＂＇]/g;
/**
 * 分享出去的录音文件名：录音有名字（起的名字 / 原文件名）→「名字.m4a」（几段同名的加 (2)）；
 * 没有 → 「2026-11-04 NN 的第一句.m4a」（几段的加 (2)；条目没有标题）
 */
export function shareName(e, clip, i, speakers) {
  const ext = '.' + extForMime(clip.mime);
  const stem = clipFileStem(clip);
  if (stem) {
    const same = e.audio.filter((a, k) => k < i && clipFileStem(a) === stem).length;
    return stem + (same ? ` (${same + 1})` : '') + ext;
  }
  const words = sanitizeFileName(String(firstNNLine(e.text, speakers) || '').replace(QUOTES, ''), 24);
  return sanitizeFileName(`${e.date}${words ? ' ' + words : ''}`, 60) + (e.audio.length > 1 ? ` (${i + 1})` : '') + ext;
}

// ---------- 录音的名字 ----------
const fallbackName = (n) => t('clip.fallback', { n });

/** 播放器上面的一行：录音的名字 + ✎，点了改名 */
export function clipCaption(clip, i, onRename) {
  const name = clipLabel(clip, i, fallbackName);
  return h('button.clip-cap', { type: 'button', 'aria-label': t('clip.renameLabel', { name }), title: t('clip.rename'), onclick: onRename },
    h('span.clip-cap-name', null, name), icon('pencil'));
}

/**
 * 改名的小窗（不在页面里，同步重画页面时不会打断输入）。点「保存」→ onSave(输入的名字)：
 * 调用的地方用 renameClip(最新的 audio, sha, 名字) 改（空着 = 回到默认名：原文件名，没有就是「录音 1」；整理规则见 core/clips.js）
 */
export function renameClipSheet(ctx, clip, i, onSave) {
  const def = origBase(clip) || fallbackName(i + 1);
  const input = h('input.clip-name-in', { type: 'text', value: ownName(clip) || origBase(clip), placeholder: def, maxlength: CLIP_NAME_MAX,
    autocomplete: 'off', enterkeyhint: 'done', 'aria-label': t('clip.renameTitle'),
    onkeydown: (ev) => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); save(); } } });
  const s = ctx.sheet(h('div.clip-ren', null, input,
    h('p.f-help', null, t('clip.renameHint', { name: def })),
    clip.origName && ownName(clip) ? h('p.f-help', null, t('clip.origName', { name: clip.origName })) : null), {
    title: t('clip.renameTitle'), cls: 'clip-ren-sheet',
    foot: [h('button.btn', { type: 'button', onclick: () => s.close() }, t('common.cancel')),
      h('button.btn.primary', { type: 'button', onclick: () => save() }, t('common.save'))],
  });
  function save() { s.close(); onSave(input.value); }
  input.focus(); input.select();          // 在点按里就把焦点给输入框：iOS 才会马上弹出键盘（放到 setTimeout 里键盘不一定出来，页面却被挪动）
  return s;
}
// ---------- 录音的 ⋯：剪辑、移到另一条、单独成一条 ----------
/** 这段录音正在转文字（ui/stt.js 的任务 key 是「条目 id|sha」） */
const sttBusy = (id, sha) => { const j = sttJob(); return !!j && sttRunning(j) && j.key === id + '|' + sha; };
/**
 * 录音的 ⋯ 面板（详情页、编辑页共用）：剪辑… / 移到另一条梦话… / 单独成一条 / 改名字（rename: false 不要这一行）。
 * 点了 → go('edit' | 'move' | 'split' | 'rename')。正在转文字的那段前三行不能点；只有这一段又没字的「单独成一条」不能点（下面一行小字说为什么）。
 * entry：按这个算（编辑页给工作副本：没保存的字也算），不给就是 ctx.entry(id)
 */
export function clipMenu(ctx, id, sha, go, { rename = true, entry = null } = {}) {
  const e = entry || ctx.entry(id), i = e ? (e.audio || []).findIndex(a => a.sha256 === sha) : -1;
  if (i < 0) return null;
  const busy = sttBusy(id, sha), lone = !canSplitOff(e, sha);
  return ctx.sheet((api) => {
    const row = (ic, label, what, { hint = null, off = null } = {}) => h('button.group-row.e-menu-row', { type: 'button', disabled: !!off, dataset: { act: what },
      onclick: () => { api.close(); go(what); } }, icon(ic), h('span.e-menu-t', null, h('span', null, label), (off || hint) ? h('small', null, off || hint) : null));
    const stt = busy ? t('clip.menuBusyStt') : null;
    return h('div.group.e-menu', null,
      row('scissors', t('clip.menuEdit'), 'edit', { hint: t('clip.menuEditHint'), off: stt }),
      row('moveTo', t('clip.menuMove'), 'move', { off: stt }),
      row('plus', t('clip.menuSplitOff'), 'split', { hint: t('clip.menuSplitOffHint'), off: stt || (lone ? t('clip.menuOnlyOne') : null) }),
      rename ? row('pencil', t('clip.menuRename'), 'rename') : null);
  }, { title: clipLabel(e.audio[i], i, fallbackName), cls: 'e-menu-sheet clip-menu-sheet' });
}

/** 「这条就空了」的面板里这条怎么叫：日期时间 · 第一句（record.js 的 entryLabel） */
const whatOf = (ctx, e) => entryLabel(e, ctx.state.settings.speakers, ctx.lang());
/** 移动提示里那条怎么叫（短，手机上一两行）：和这条同一天 → 只说时间（不知道时间就是日期）；别的日子 → 月日（不同年才带年份）和时间。不带原话 */
function shortWhat(ctx, e, src) {
  const lang = ctx.lang(), time = fmtTime(e.time, lang);
  if (src && e.date === src.date && time) return time;
  return fmtEntryDate(e, lang, { year: !!src && String(e.date).slice(0, 4) !== String(src.date).slice(0, 4), sep: daySep(lang) });
}
/** 这条移完就空了：问要不要一起删掉 → true（删掉）| false（留着）| null（关掉面板：不移） */
function askEmpty(ctx, src) {
  return new Promise((resolve) => {
    let answer = null;
    const s = ctx.sheet(h('p.confirm-msg', null, t('move.emptyMsg', { what: whatOf(ctx, src) })), {
      title: t('move.emptyTitle'), cls: 'confirm mv-empty', onClose: () => resolve(answer),
      foot: [h('button.btn', { type: 'button', onclick: () => { answer = false; s.close(); } }, t('move.emptyKeep')),
        h('button.btn.primary', { type: 'button', onclick: () => { answer = true; s.close(); } }, t('move.emptyDelete'))],
    });
  });
}
/** 录音文件头里的录音时间（单独成一条、这段没有开始时刻时用；最多等 1 秒，只看本机的） */
async function headerTime(ctx, sha) {
  const late = (p) => Promise.race([p, new Promise(r => setTimeout(() => r(null), 1000))]);
  try {
    const rec = await late(Promise.resolve(ctx.audio.getClip(sha)));
    if (!rec || !rec.blob) return null;
    const h0 = await late(readAudioHeader(rec.blob));
    return (h0 && h0.meta && h0.meta.createdAt) || null;
  } catch (e) { return null; }
}
/** 现在打开着的是不是这一条的详情页（ctx.route；测试里没有 → 当作是） */
const onEntry = (ctx, id) => !ctx.route || (ctx.route.name === 'entry' && ctx.route.id === id && !ctx.route.sub);
/**
 * 移（或单独成一条）：一次 mutate，提示条上能撤销（撤销不用 ctx.undo，见 core/clipOps.js）。
 * 这条空了、一起删掉了：换到那条去（替换掉这一页，同「删除」不停在已经删除的这条上）；撤销时还在那条上就换回这条
 */
async function applyMove(ctx, { srcId, sha, dstId, deleteSrc }) {
  const src = ctx.entry(srcId), clip = src && src.audio.find(a => a.sha256 === sha);
  const fields = !dstId && clip ? splitOffFields(src, clip, { at: Number.isFinite(clip.startedAt) ? null : await headerTime(ctx, sha) }) : null;
  const here = onEntry(ctx, srcId);
  let r;
  try { r = ctx.mutate(s => moveClip(s, { srcId, sha, dstId, fields, deleteSrc, now: Date.now() })); }
  catch (e) { ctx.toast(t('common.renderError') + ((e && e.message) || String(e)), { ms: 8000 }); return null; }
  if (!r || !r.ok) { ctx.toast(t(r && r.why === 'dstGone' ? 'move.dstGone' : r && r.why === 'has' ? 'move.has' : 'move.srcGone'), { ms: 6000 }); return null; }
  const rc = r.receipt, what = shortWhat(ctx, ctx.entry(rc.dstId), src);
  const went = rc.deletedSrc && here;
  if (went) ctx.navigate('/e/' + enc(rc.dstId), { replace: true });
  const msg = rc.created ? t('move.splitDone', { what }) : t(rc.deletedSrc ? 'move.doneDeleted' : 'move.done', { what });
  ctx.toast(msg + (rc.created && rc.deletedSrc ? '\n' + t('common.deletedOne') : ''), { ms: 10000, action: { label: t('common.undo'), run: () => {
    let u;
    try { u = ctx.mutate(s => undoMove(s, rc, Date.now())); } catch (e) { u = null; }
    if (u && u.ok && went && onEntry(ctx, rc.dstId)) ctx.navigate('/e/' + enc(rc.srcId), { replace: true });
    ctx.toast(u && u.ok ? t('common.undone') : t('move.undoFail'), { ms: 4000 });
  } } });
  return rc;
}

/**
 * 「移到另一条梦话…」：面板里先是搜索框（不自动弹键盘），再是同一天、前后几天、最近的（core/clipOps.js 的 moveTargets）。
 * 已经有这段录音的那条不能选。点一条就移（能撤销，不再确认）；这条移完就空了先问一句
 */
export function openMove(ctx, id, sha) {
  const src = ctx.entry(id), i = src && !src.deleted ? src.audio.findIndex(a => a.sha256 === sha) : -1;
  if (i < 0) { ctx.toast(t('move.srcGone'), { ms: 6000 }); return null; }
  const lang = ctx.lang(), sp = () => ctx.state.settings.speakers, sep = daySep(lang);
  let q = '';
  const input = h('input.mv-q', { type: 'search', placeholder: t('move.search'), 'aria-label': t('move.search'), autocomplete: 'off', enterkeyhint: 'search',
    oninput: () => { q = input.value; draw(); } });
  const list = h('div.mv-list');
  const s = ctx.sheet(h('div.mv', null, h('label.search.mv-search', null, icon('search'), input), list),
    { title: t('move.title', { name: clipLabel(src.audio[i], i, fallbackName) }), wide: ctx.layout() !== 'phone', cls: 'mv-sheet' });
  function row({ entry: e, has }) {
    const line = firstLine(e, sp()), n = (e.audio || []).length;
    const secs = (e.audio || []).reduce((x, c) => x + (Number(c.durationSec) || 0), 0);
    const clips = n ? (secs > 0 ? t('move.clips', { n, dur: fmtDuration(secs) }) : t('move.clipsN', { n })) : null;
    return h('button.group-row.mv-row', { type: 'button', disabled: has, dataset: { id: e.id }, onclick: () => pick(e.id) },
      h('span.mv-body', null,
        h('span.mv-date', null, fmtEntryDate(e, lang, { sep }), e.status === 'inbox' ? h('span.pill.rose.mv-pill', null, t('entry.inbox')) : null),
        h('span.mv-prev' + (line ? '.kai' : '.ph'), null, line || t('move.noText')),
        has ? h('span.mv-has', null, t('move.has')) : clips ? h('span.mv-clips', null, clips) : null));
  }
  function draw() {
    const cur = ctx.entry(id) || src, r = moveTargets(ctx.entries(), cur, sha, { q, lang, speakers: sp() });
    if (r.query) {
      list.replaceChildren(h('p.group-h.mv-found', null, r.found ? t('move.found', { n: r.found }) : t('move.none')),
        ...(r.rows.length ? [h('div.group', null, r.rows.map(row))] : []));       // replaceChildren(null) 会写出「null」
      return;
    }
    if (!r.sections.length) { list.replaceChildren(h('p.empty.mv-none', null, t('move.noOthers'))); return; }
    list.replaceChildren(...r.sections.flatMap(sec => [h('h3.group-h.mv-h', null, t('move.' + sec.key)), h('div.group', null, sec.rows.map(row))]));
  }
  async function pick(dstId) {
    s.close();
    const cur = ctx.entry(id);
    let deleteSrc = false;
    if (cur && !cur.deleted && leavesEmpty(cur, sha)) { const a = await askEmpty(ctx, cur); if (a == null) return; deleteSrc = a; }
    applyMove(ctx, { srcId: id, sha, dstId, deleteSrc });
  }
  draw();
  return s;
}
/** 第一句（原话的第一行，同列表卡片；没有就是草稿的第一行、录音的名字）：「移到…」里每一行下面那一句 */
function firstLine(e, speakers) {
  const cut = (x) => ([...x].length > 40 ? [...x].slice(0, 39).join('') + '…' : x);
  const first = previewLines(e.text, speakers, 1)[0], line = first ? String(first.content || '').replace(/\s+/g, ' ').trim() : '';
  if (line) return cut((first.who ? speakers[first.who].emoji + ' ' : '') + line);
  const d = e.draft && String(e.draft.text || '').trim();
  if (d) return cut(d.split('\n')[0]);
  const name = (e.audio || []).map(a => clipLabel(a, 0, () => '')).find(Boolean);
  return name ? '🎙 ' + cut(name) : '';
}
/** 「单独成一条」：新建一条待整理的梦话，只放这段录音（时间按这段开始的时刻 / 文件里的录音时间 / 这条的日期）。留在这一页；能撤销 */
export async function splitOff(ctx, id, sha) {
  const src = ctx.entry(id);
  if (!src || src.deleted || !src.audio.some(a => a.sha256 === sha)) { ctx.toast(t('move.srcGone'), { ms: 6000 }); return null; }
  let deleteSrc = false;
  if (leavesEmpty(src, sha)) { const a = await askEmpty(ctx, src); if (a == null) return null; deleteSrc = a; }
  return applyMove(ctx, { srcId: id, sha, dstId: null, deleteSrc });
}

/** 分享出去的文字：日期行、空一行、原话（原样；条目没有标题） */
export function shareText(e, lang) {
  return [fmtEntryDate(e, lang), '', e.text].join('\n').trim();
}

function weekday(date, lang) {
  const [y, m, d] = String(date).split('-').map(Number);
  try { return new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : lang === 'zh-Hant-TW' ? 'zh-TW' : 'zh-CN', { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d))); }
  catch (e) { return ''; }
}

// ---------- 页面 ----------
export function render(main, params, ctx, deps = {}) {
  if (params.sub === 'history') return renderHistory(main, params, ctx);
  if (params.sub === 'clip') return renderClipEdit(main, params, ctx, deps.clipedit || {});
  const id = params.id;
  const purgeOn = deps.purgeEnabled ?? PURGE_ENABLED, player = deps.player || audioPlayer;
  let players = [], leaving = false, purging = false, share = { key: null, ready: null };
  const sp = () => ctx.state.settings.speakers;
  const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fileInput = h('input', { type: 'file', accept: AUDIO_ACCEPT, multiple: true, hidden: true,
    onchange: (ev) => { const fl = [...ev.target.files]; ev.target.value = ''; if (fl.length) addFiles(fl); } });

  const navbar = (actions) => h('header.navbar', null,
    params.pane === 'detail' ? h('span') : h('button.back', { type: 'button', onclick: () => ctx.back('/') }, icon('back'), t('nav.list')),
    h('span'), actions || h('span'));

  function build() {
    const e = ctx.entry(id);
    if (!e) {
      const purged = !!(ctx.tombstone && ctx.tombstone(id));       // 永久删除了（墓碑）：ctx.entry 不给
      return [navbar(), h('div.page', null, h('p.empty', null, t(purged ? 'entry.purgedNote' : 'common.notFound')))];
    }
    if (e.deleted) {
      // 已删除（从「最近删除」点进来）：只读地看一眼原话、听一下录音，决定要不要恢复（开关开着时也能在这里永久删除）。
      // 录音只能听（不能改名、转文字）；正在永久删除（等先同步的那一下）时两个按钮都先不能点
      const by = byLabel(deletionBy(e), sp()), left = leftText(ctx, 'e:' + id, purgeOn), H = audioHolders(ctx.state), nRm = (e.removedAudio || []).filter(x => !hiddenMove(ctx.state, id, x, H)).length;
      const clips = (e.audio || []).map((c, i) => {
        const p = player({ getBlob: () => ctx.clipBlob(c.sha256, c.mime), durationSec: c.durationSec, key: c.sha256 });
        players.push(p);
        return h('div.e-clip', null, h('p.e-clip-cap', null, clipLabel(c, i, fallbackName)), p);
      });
      return [navbar(), h('article.page.entry.e-gone', null,
        h('div.e-banner', { role: 'status' }, h('span', null, t('entry.deleted'), by ? h('small.e-banner-by', null, t('hist.deletedBy', { by, when: fmtAgo(e.deletedAt, ctx.lang()) })) : null,
          left ? h('small.e-banner-by', null, left) : null,
          nRm ? h('small.e-banner-by', null, t(purgeOn ? 'deleted.hasRemoved' : 'deleted.hasRemovedKeep', { n: nRm })) : null),
          h('span.e-banner-acts', null,
            h('button.btn.small.soft', { type: 'button', disabled: purging, onclick: () => ctx.restore(id) }, t('common.restore')),
            purgeOn ? h('button.btn.small.danger', { type: 'button', disabled: purging, onclick: () => purge(e) }, purging ? t('deleted.purging') : t('common.purge')) : null)),
        h('header.e-head', null, h('h1.e-big', null, fmtEntryDate(e, ctx.lang(), { sep: daySep(ctx.lang()) }))),
        clips.length ? h('div.e-audio', null, clips) : null,
        e.text.trim() ? chatView(e.text, sp(), { hasAudio: clips.length > 0, onCue: toPlayer }) : null,
        h('p.e-foot.e-by', null, h('a', { href: '#/e/' + enc(id) + '/history' }, t('hist.title'))))];
    }
    const lang = ctx.lang();
    prepShare(e);
    const actions = h('span.nb-actions', null,
      h('button.icon-btn.e-fav', { type: 'button', 'aria-pressed': String(e.fav), 'aria-label': t(e.fav ? 'list.unfav' : 'list.fav'), title: t(e.fav ? 'list.unfav' : 'list.fav'),
        onclick: () => ctx.update(id, { fav: !e.fav }) }, icon('star')),
      h('button.icon-btn', { type: 'button', 'aria-label': t('common.share'), title: t('common.share'), onclick: () => doShare(e) }, icon('share')),
      h('button.icon-btn', { type: 'button', 'aria-label': t('common.more'), title: t('common.more'), onclick: () => menu(e) }, icon('more')));

    // 页头：日期 + 时间最大（条目没有标题）
    const wd = weekday(e.date, lang);
    const big = fmtDate(e.date, lang, { year: false }) + (e.time ? daySep(lang) + fmtTime(e.time, lang) : '');
    const sub = fmtYear(e.date.slice(0, 4), lang);
    const chips = [
      e.timeSource ? h('span.pill', null, icon('clock'), t('entry.src.' + e.timeSource)) : null,
      e.status === 'inbox' ? h('span.pill.rose', null, t('entry.inbox')) : null,
      e.source.kind === 'apple-notes' ? h('span.pill', null, t('entry.fromNotes')) : null,
      e.source.kind === 'audio-import' ? h('span.pill', null, t('entry.fromImport')) : null,
      e.source.kind === 'recovered' ? h('span.pill.amber', null, t('entry.recovered')) : null,
      e.badDate ? h('span.pill.amber', null, t('entry.badDate', { date: e.badDate })) : null,
    ].filter(Boolean);

    const clips = e.audio.map((c, i) => {
      const p = audioPlayer({ getBlob: () => ctx.clipBlob(c.sha256), durationSec: c.durationSec, key: c.sha256 });
      players.push(p);
      const cap = clipCaption(c, i, () => rename(c.sha256));
      const more = h('button.icon-btn.e-clip-more', { type: 'button', 'aria-label': t('clip.moreLabel', { name: clipLabel(c, i, fallbackName) }), title: t('common.more'),
        onclick: () => clipMenu(ctx, id, c.sha256, (what) => clipAct(what, c.sha256)) }, icon('more'));
      return h('div.e-clip', null, h('div.e-clip-head', null, cap, more), p, clipTranscriber(ctx, e, c));     // 「转成文字（草稿）」
    });

    const nn = sp().nn.name || 'NN';
    const words = e.text.trim()
      ? chatView(e.text, sp(), { hasAudio: e.audio.length > 0, onCue: toPlayer })
      : h('a.e-write', { href: '#/edit/' + enc(id) }, h('span.kai', null, t('entry.noTextHint', { nn })), h('span.btn.soft.small', null, icon('pencil'), t('entry.write')));

    // 「记于」只给在 App 里记的（导入的条目创建时间是导入那天，写出来会误导）
    const showCreated = e.createdAt && (e.source.kind === 'app' || e.source.kind === 'recovered');
    return [
      navbar(actions),
      h('article.page.entry', null,
        h('header.e-head', null,
          h('h1.e-big', null, big),
          h('p.e-sub', null, h('span', null, [sub, wd].filter(Boolean).join(' · ')),
            h('a.e-edit', { href: '#/edit/' + enc(id), 'aria-label': t('entry.editDate'), title: t('entry.editDate') }, icon('pencil'))),
          chips.length ? h('div.e-chips', null, chips) : null),
        clips.length ? h('div.e-audio', null, clips) : null,
        draftView(ctx, e),               // 草稿紧跟在录音下面：边听边改，「填进原话」
        words,
        e.note && e.note.trim() ? h('section.e-note', null, h('h2.e-h', null, t('entry.note')), h('div.e-note-body', null, e.note)) : null,
        showCreated ? h('p.e-foot', null, t('entry.created', { time: fmtInstant(e.createdAt, lang, { year: true }) })) : null,
        lastEditedLine(e, ctx)),
      e.status === 'inbox' ? h('div.bottom-bar.e-done', null,
        h('button.btn.primary.big', { type: 'button', onclick: () => ctx.update(id, { status: 'done' }, { undoLabel: t('entry.doneToast') }) }, icon('check'), t('entry.done'))) : null,
      fileInput,
    ];
  }

  function draw(first = false) {
    const sc = ctx.layout() === 'phone' ? document.scrollingElement : main;
    const top = sc ? sc.scrollTop : 0;
    for (const p of players) p.destroy();
    players = [];
    main.replaceChildren(...build().filter(Boolean));
    if (!first && sc) sc.scrollTop = top;
  }

  // 「🎙 录音」标签：滚到对应的播放器（第 k 个标签 → 第 k 段，多出来的标签 → 最后一段），焦点放到 ▶
  function toPlayer(k = 0) {
    const p = players[Math.min(k, players.length - 1)];
    if (!p) return;
    p.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'center' });
    p.classList.remove('flash'); void p.offsetWidth; p.classList.add('flash');
    const btn = p.querySelector('button');
    if (btn) btn.focus({ preventScroll: true });
  }

  // ---------- 录音的 ⋯ ----------
  function clipAct(what, sha) {
    if (what === 'edit') ctx.navigate('/e/' + enc(id) + '/clip/' + sha);
    else if (what === 'move') openMove(ctx, id, sha);
    else if (what === 'split') splitOff(ctx, id, sha);
    else if (what === 'rename') rename(sha);
  }

  // ---------- 录音改名 ----------
  function rename(sha) {
    const e = ctx.entry(id);
    const i = e ? e.audio.findIndex(a => a.sha256 === sha) : -1;
    if (i < 0) return;
    renameClipSheet(ctx, e.audio[i], i, (name) => {
      const cur = ctx.entry(id);                 // 小窗开着的时候可能同步进来了新的录音列表：在最新的上面改
      if (!cur || cur.deleted) return;
      const next = renameClip(cur.audio, sha, name);
      if (next !== cur.audio) ctx.update(id, { audio: next }, { undoLabel: t('clip.renamed') });
    });
  }

  // ---------- ⋯ 菜单 ----------
  function menu(e) {
    const lang = ctx.lang();
    ctx.sheet((api) => {
      const row = (ic, label, fn, cls = '') => h('button.group-row' + cls, { type: 'button', onclick: () => { api.close(); fn(); } }, icon(ic), h('span', null, label));
      return h('div.group.e-menu', null,
        row('pencil', t('common.edit'), () => ctx.navigate('/edit/' + enc(id))),
        row('import', t('entry.addAudio'), () => fileInput.click()),
        row('mic', t('entry.recordNow'), () => ctx.navigate('/rec?attach=' + enc(id))),
        e.status === 'inbox'
          ? row('check', t('entry.done'), () => ctx.update(id, { status: 'done' }, { undoLabel: t('entry.doneToast') }))
          : row('clock', t('entry.markInbox'), () => ctx.update(id, { status: 'inbox' }, { undoLabel: t('entry.inboxToast') })),
        row('history', t('hist.title'), () => ctx.navigate('/e/' + enc(id) + '/history')),
        row('trash', t('common.delete'), remove, '.danger'));
    }, { title: fmtEntryDate(e, lang, { sep: daySep(lang) }), cls: 'e-menu-sheet' });
  }
  function remove() {
    leaving = true;                       // 删掉以后不在这页重画「已删除」，直接回列表（10 秒内可以撤销）
    if (params.pane === 'detail') ctx.navigate(ctx.home(), { replace: true }); else ctx.back('/');     // 双栏：回到列表或日历（看用户上次选的）
    ctx.remove(id);
  }
  /** 已删除的这条永久删除（同「最近删除」的确认框）：删掉了 → 回「最近删除」；期间在别的设备上改过、没删 → 留在这页重画。
   *  点了确认以后（开着同步要先同步一次，最多 10 秒）按钮写「正在永久删除…」、恢复和永久删除都不能点，也不跟着数据重画 */
  async function purge(e) {
    if (purging) return;
    let r = null;
    try { r = await askPurge(ctx, { entries: [{ id, at: e.updatedAt }] }, { onGo: () => { leaving = true; purging = true; draw(); } }); }
    finally { purging = false; }
    if (r && (r.done || []).includes(id)) { ctx.back('/deleted'); return; }
    leaving = false; draw();
  }

  // ---------- 添加录音（文件） ----------
  // 同一个文件（原文件或者转出来的 m4a 的 sha256 对得上，clipKeys）已经在这条里：不转、不存，说一句；在别的条目里：照样加，说一句
  async function addFiles(fl) {
    const e0 = ctx.entry(id), dups = [], later = [];
    const got = await readClipFiles(fl, ctx, { have: new Set(((e0 && e0.audio) || []).flatMap(clipKeys)), dups, notes: later, m4a: deps.m4a });
    const e = ctx.entry(id);
    if (!e || e.deleted) return;
    const have = new Set(e.audio.flatMap(clipKeys)), notes = dups.map(name => t('entry.audioDup', { name }));
    const elsewhere = new Set(ctx.entries().filter(x => x.id !== id).flatMap(x => x.audio.flatMap(clipKeys)));
    const fresh = got.filter(g => {
      const keys = clipKeys(g.clip);
      if (keys.some(k => have.has(k))) { notes.push(t('entry.audioDup', { name: g.clip.origName })); return false; }
      if (keys.some(k => elsewhere.has(k))) notes.push(t('entry.audioElsewhere', { name: g.clip.origName }));
      for (const k of keys) have.add(k);
      return true;
    });
    notes.push(...later);
    if (!fresh.length) { if (notes.length) ctx.toast(notes.join('\n'), { ms: 9000 }); return; }
    ctx.update(id, { audio: [...e.audio, ...fresh.map(g => g.clip)] });
    // 这条还不知道时间、录音文件里的时间正好是同一天 → 问一句要不要用（不自动改）
    const tz = e.tz || systemTz();
    const at = !e.time && fresh.map(g => g.createdAt).find(Boolean);
    const p = at ? localParts(at, tz || undefined) : null;
    const msg = [t('entry.audioAdded', { n: fresh.length }), ...notes].join('\n');
    if (p && p.date === e.date) {
      ctx.toast(msg, { ms: 10000, action: { label: t('entry.useRecTime', { time: fmtTime(p.time, ctx.lang()) }),
        run: () => ctx.update(id, { time: p.time, recordedAt: at.toISOString(), tz, timeSource: 'mp4' }) } });
    } else ctx.toast(msg, notes.length ? { ms: 9000 } : undefined);
  }

  // ---------- 分享 ----------
  // 本机有的录音进页面就读好：navigator.share 要在点按的那一刻调用，来不及先读数据库
  function prepShare(e) {
    const key = e.audio.map((a, i) => a.sha256 + '|' + shareName(e, a, i, sp())).join(',');   // 改了名也要重新准备（文件名变了）
    if (share.key === key) return;
    share = { key, ready: null };
    const mine = share;
    Promise.all(e.audio.map(async (c, i) => {
      const rec = await ctx.audio.getClip(c.sha256).catch(() => null);
      return rec && rec.blob ? new File([rec.blob], shareName(e, c, i, sp()), { type: baseMime(c.mime) || 'audio/mp4' }) : null;
    })).then(fs => { mine.ready = fs; }, () => { mine.ready = e.audio.map(() => null); });
  }
  function doShare(e) {
    const text = shareText(e, ctx.lang());
    const ready = share.ready;
    if (e.audio.length && (!ready || ready.some(f => !f))) { shareLater(e, text); return; }
    sendShare(text, ready || []);
  }
  // 录音不在本机：先下载（可能要等），再给一个新的「分享」按钮（分享必须在点按里发起）
  function shareLater(e, text) {
    const s = ctx.sheet(h('p.muted', null, t('player.loading')), { title: t('common.share') });
    Promise.all(e.audio.map(async (c, i) => {
      const blob = await ctx.clipBlob(c.sha256).catch(() => null);
      return blob ? new File([blob], shareName(e, c, i, sp()), { type: baseMime(c.mime) || 'audio/mp4' }) : null;
    })).then(fs => {
      const files = fs.filter(Boolean);
      s.body.replaceChildren(
        h('p.e-share-msg', null, files.length < fs.length ? t('entry.shareMissing') : t('entry.shareReady')),
        h('button.btn.primary.block', { type: 'button', onclick: () => { s.close(); sendShare(text, files.length < fs.length ? [] : files); } }, icon('share'), t('common.share')));
    });
  }
  function sendShare(text, files) {
    const data = files.length ? { files, text } : { text };
    const can = typeof navigator.share === 'function' && (!files.length || (navigator.canShare && navigator.canShare({ files })));
    if (!can) { fallbackShare(text, files); return; }
    navigator.share(data).catch(err => {
      if (err && err.name === 'AbortError') return;          // 用户取消
      ctx.toast(t('entry.shareFail', { msg: (err && err.message) || String(err) }));
    });
  }
  async function fallbackShare(text, files) {
    const ok = await copyText(text);
    for (const f of files) download(f.name, f, f.type);
    ctx.toast(files.length ? t('entry.shareCopied') : ok ? t('entry.textCopied') : t('common.copyFail'));
  }

  draw(true);
  ctx.on('layout', () => draw());                 // 换栏：返回按钮要不要显示
  return {
    onChange: () => { if (!leaving) draw(); },
    cleanup: () => { for (const p of players) p.destroy(); players = []; },
  };
}
