// 剪辑、移动录音：改数据的那几步（都在 ctx.mutate 里调，同步函数，直接改 state；页面在 views/clipedit.js、views/entry.js）。
//   applyClipEdit：剪辑页「保存」——剪好的新录音换掉原来的（放在原来的位置），原来的进「移除的录音」（记下 editedInto：剪成了哪几段，
//     「最近删除」里写「剪辑前的原录音」），草稿里转出的字跟着新录音走。撤销就是普通的撤销（state.undo：原来的回来，剪好的进「移除的录音」）。
//   moveClip：「移到另一条梦话…」「单独成一条」——这段录音从这条拿到那条（新的一条：待整理），不重新编码、不碰录音库。
//     这条里留一条带 movedTo 的「移除的录音」记录：那边还在用它、或者那边的「移除的录音」里有它（在那边剪辑了、移除了）时不列出来、不算 30 天
//     （store.js hiddenMove），那边永久删除时跟着一起删（movedUpstream）。没有这条记录的话，
//     还没同步的设备改了那条（整条较新的那份赢，只在旧的那份里的录音会被丢掉）就会让这段录音哪条都不在；有了它，那时它会在这条的「最近删除」里出现。
//     那条里的这一项 addedAt = 现在（「刚加进这条」：盖过那条以前永久删除留下的记号）。草稿里它转出的字也跟过去。这条空了可以一起删掉（放进「最近删除」）。
//   undoMove：移动的撤销（提示条上的「撤销」）：放回原来的位置，草稿放回原样（期间没改过的话）；新建的那条没动过就整条丢掉（discarded，不进「最近删除」）。
//     不用 state.undo：它会把那条的录音列表换回去，这段录音就成了那条里的「移除的录音」，「最近删除」里多出一项看不懂的。
//   moveTargets：「移到…」的候选（同一天、前后几天、最近的；搜索）；splitOffFields：「单独成一条」的日期时间。
// import 时什么都不做。
import { canon, makeEntry, deletedRecord, restoredRecord, sameClip, byNewest } from './store.js';
import { remapParts } from './clipEdit.js';
import { mergeDraft } from './transcribe.js';
import { recTimeFields } from './drafts.js';
import { localParts, systemTz, fmtEntryDate, fmtDate } from './dates.js';
import { matchEntry } from './search.js';
import { isObj, str } from './util.js';

const arr = (v) => (Array.isArray(v) ? v : []);
const okPart = (p) => isObj(p) && typeof p.sha256 === 'string' && typeof p.text === 'string';
const joinParts = (parts) => parts.map(p => p.text).join('\n\n');
const live = (e) => !!e && !e.deleted && !e.purged;
const stampAt = (e, now) => Math.max(now, (Number(e && e.updatedAt) || 0) + 1);
/** 草稿和 normalizeEntry 整理出来的一样（比「期间改过没有」用） */
const normDraft = (d) => (isObj(d) ? { ...d, text: str(d.text), source: str(d.source) } : null);
const sameDraft = (a, b) => canon(normDraft(a)) === canon(normDraft(b));

// ---------- 剪辑 ----------
/**
 * 剪辑页「保存」：plan = { entryId, outs, dropped }
 *   outs：剪辑页的每段输出（按顺序）{ changed, sha, item, uses, anchor }——changed：要新存的（item 是存好的新录音那一项，sha = item.sha256）；
 *     没改的 sha 是原来那段的；uses：用到的原来的录音（按出现的先后）；anchor：第一个范围是哪段（新录音放在它原来的位置）
 *   dropped：没有输出再用到的原来的录音（合并以后又整段删掉了）
 * 条目不在了、删除了、永久删除了 → { ok: false, why: 'gone' }；要换掉的录音有不在这条里的（别的设备刚移除、移走了）→ 'changed'。都不改数据。
 * 成了 → { ok: true, added, removed }
 */
export function applyClipEdit(s, plan, now = Date.now()) {
  const E = s.data.entries, e = E[plan.entryId];
  if (!live(e)) return { ok: false, why: 'gone' };
  const have = new Set(arr(e.audio).map(a => a.sha256)), changed = plan.outs.filter(o => o.changed);
  const consumed = new Set([...changed.flatMap(o => o.uses), ...arr(plan.dropped)]);
  if ([...consumed].some(sha => !have.has(sha))) return { ok: false, why: 'changed' };
  if (!consumed.size) return { ok: true, added: [], removed: [] };
  // 新的录音列表：按条目现在的顺序走一遍；剪到的原来那段在它的位置换成新的（锚在它上面的几段，按输出的顺序），没剪到的原样（期间改的名字留着），
  // 剪辑页不知道的（期间同步来的）也原样
  const byAnchor = new Map();
  for (const o of changed) { if (!byAnchor.has(o.anchor)) byAnchor.set(o.anchor, []); byAnchor.get(o.anchor).push(o); }
  const audio = [];
  for (const c of arr(e.audio)) {
    if (!consumed.has(c.sha256)) { audio.push(c); continue; }
    const mine = byAnchor.get(c.sha256);
    if (mine) { for (const o of mine) audio.push(o.item); byAnchor.delete(c.sha256); }
  }
  const at = stampAt(e, now);
  const into = (sha) => [...new Set(changed.filter(o => o.uses.includes(sha)).map(o => o.item.sha256))];
  const recs = arr(e.audio).filter(c => consumed.has(c.sha256)).map(c => { const { restoredAt, ...x } = c; return { ...x, removedAt: at, editedInto: into(c.sha256) }; });
  const removedAudio = [...arr(e.removedAudio).filter(r => !consumed.has(r.sha256)), ...recs];
  const draft = remapParts(e.draft, { outs: plan.outs.map(o => ({ changed: !!o.changed, sha: o.changed ? o.item.sha256 : o.sha, uses: o.uses })), order: audio.map(a => a.sha256) });
  E[e.id] = { ...e, audio, removedAudio, draft };
  return { ok: true, added: changed.map(o => o.item.sha256), removed: [...consumed] };
}

// ---------- 移动 ----------
/** 草稿去掉这段录音转出的字：没改过的草稿重新拼（没剩下字就是 null），改过的只去掉那一段的记录、字不动 */
export function withoutPart(draft, sha) {
  if (!isObj(draft) || !Array.isArray(draft.parts)) return draft ?? null;
  const valid = draft.parts.filter(okPart), part = valid.find(p => p.sha256 === sha);
  if (!part) return draft;
  const parts = draft.parts.filter(p => p !== part), d = { ...draft, parts };
  if (str(draft.text) === joinParts(valid)) d.text = joinParts(parts.filter(okPart));
  if (!parts.length) delete d.parts;
  return d.parts || str(d.text).trim() ? d : null;
}
const blank = (e) => !arr(e.audio).length && !str(e.text).trim() && !str(e.note).trim() && !str(e.draft && e.draft.text).trim();
/** 这段录音移走以后，这条就没有录音、也没有字了（原话、背景、草稿都空）：要问一句要不要一起删掉 */
export const leavesEmpty = (src, sha) => !!src && blank({ ...src, audio: arr(src.audio).filter(a => a.sha256 !== sha), draft: withoutPart(src.draft, sha) });
/** 「单独成一条」能不能点：这条只有这一段、又没有别的字（会做出一条一模一样的）→ false */
export const canSplitOff = (src, sha) => !!src && !(arr(src.audio).length === 1 && arr(src.audio)[0].sha256 === sha && leavesEmpty(src, sha));

/** 放进那条的位置：这段和那条里每段都有开始的时刻 → 按时刻插进去；不然放在最后 */
function placeIn(audio, item) {
  const list = arr(audio);
  if (!Number.isFinite(item.startedAt) || !list.every(a => Number.isFinite(a.startedAt))) return [...list, item];
  const k = list.findIndex(a => a.startedAt > item.startedAt);
  return k < 0 ? [...list, item] : [...list.slice(0, k), item, ...list.slice(k)];
}

/**
 * 移一段录音：o = { srcId, sha, dstId（null = 单独成一条）, fields（单独成一条：splitOffFields 算好的日期时间和 source）, deleteSrc, now }
 * → { ok: true, receipt } | { ok: false, why: 'srcGone' | 'dstGone' | 'has' }（都不改数据）
 * receipt（撤销用，只在提示条里）：{ srcId, dstId, created, deletedSrc, sha, index, item, removedAt, srcDraft: { before, after }, dstDraft: { before, after } }
 */
export function moveClip(s, { srcId, sha, dstId = null, fields = null, deleteSrc = false, now = Date.now() }) {
  const E = s.data.entries, src = E[srcId];
  const index = live(src) ? arr(src.audio).findIndex(a => a.sha256 === sha) : -1;
  if (index < 0) return { ok: false, why: 'srcGone' };
  const item = src.audio[index];
  const dst = dstId ? E[dstId] : null;
  if (dstId && !live(dst)) return { ok: false, why: 'dstGone' };
  if (dst && arr(dst.audio).some(a => sameClip(a, item))) return { ok: false, why: 'has' };
  const { restoredAt, ...plain } = item;
  const moved = { ...plain, addedAt: now };
  const d0 = isObj(src.draft) ? src.draft : null;
  const part = d0 && Array.isArray(d0.parts) ? d0.parts.filter(okPart).find(p => p.sha256 === sha) : null;
  const add = part ? { sha256: sha, text: part.text, source: str(d0.source), at: d0.at ?? null } : null;
  let id = dstId, created = false;
  if (dst) {
    const audio = placeIn(dst.audio, moved);
    E[id] = { ...dst, audio, draft: add ? mergeDraft(dst.draft, add, audio.map(a => a.sha256)) : dst.draft };
  } else {
    const f = fields || {}, kind = src.source && src.source.kind === 'audio-import' ? 'audio-import' : 'app';
    const ne = makeEntry({ date: src.date, time: null, recordedAt: null, tz: src.tz || null, timeSource: null, ...f,
      status: 'inbox', text: '', note: '', audio: [moved], draft: add ? mergeDraft(null, add, [sha]) : null,
      source: { kind, ...(src.source && src.source.night ? { night: src.source.night } : {}) } }, now);
    id = ne.id; E[id] = ne; created = true;
  }
  const removedAt = stampAt(src, now);
  let next = { ...src, audio: src.audio.filter((a, k) => k !== index), removedAudio: [...arr(src.removedAudio).filter(r => r.sha256 !== sha), { ...plain, removedAt, movedTo: id }],
    draft: part ? withoutPart(src.draft, sha) : src.draft };
  const deletedSrc = !!deleteSrc && blank(next);
  if (deletedSrc) next = deletedRecord(next, now);
  E[srcId] = next;
  return { ok: true, receipt: { srcId, dstId: id, created, deletedSrc, sha, index, item, removedAt,
    srcDraft: { before: src.draft ?? null, after: next.draft ?? null }, dstDraft: { before: dst ? dst.draft ?? null : null, after: E[id].draft ?? null } } };
}

/**
 * 撤销移动（在 mutate 里，按最新的数据）：那条、这条永久删除了，那条里已经没有这段，这条后来被删除了（不是这次移动时删的）→ { ok: false }，不改数据。
 * 这条：这次删掉的恢复；这段放回原来的位置（已经在了就不放），移走的那条记录去掉；草稿期间没改过 → 换回移动前的。
 * 那条：这次新建的、还只有这段、没写字、草稿没动过 → 整条丢掉（discarded：不进「最近删除」）；不然拿掉这段（留一条 movedTo 的记录，这条用着时不列出来），草稿同上
 */
export function undoMove(s, r, now = Date.now()) {
  const E = s.data.entries, src = E[r.srcId], dst = E[r.dstId];
  if (!src || src.purged || !dst || dst.purged) return { ok: false };
  const di = arr(dst.audio).findIndex(a => a.sha256 === r.sha);
  if (di < 0 || (src.deleted && !r.deletedSrc)) return { ok: false };
  const S0 = src.deleted ? restoredRecord(src, now) : src;
  const audio = [...arr(S0.audio)];
  if (!audio.some(a => a.sha256 === r.sha)) audio.splice(Math.min(r.index, audio.length), 0, r.item);
  E[r.srcId] = { ...S0, audio, removedAudio: arr(S0.removedAudio).filter(x => !(x.sha256 === r.sha && x.movedTo && Number(x.removedAt) === r.removedAt)),
    draft: sameDraft(S0.draft, r.srcDraft.after) ? r.srcDraft.before : S0.draft };
  const untouched = sameDraft(dst.draft, r.dstDraft.after);
  if (r.created && dst.audio.length === 1 && !str(dst.text).trim() && !str(dst.note).trim() && untouched) {
    const base = { ...dst, audio: [], draft: null, discarded: true };
    E[r.dstId] = dst.deleted ? base : { ...deletedRecord(base, now), discarded: true };
  } else {
    const { restoredAt, ...plain } = dst.audio[di];
    E[r.dstId] = { ...dst, audio: dst.audio.filter((a, k) => k !== di),
      removedAudio: [...arr(dst.removedAudio).filter(x => x.sha256 !== r.sha), { ...plain, removedAt: stampAt(dst, now), movedTo: r.srcId }],
      draft: untouched ? r.dstDraft.before : dst.draft };
  }
  return { ok: true };
}

// ---------- 移到哪条 ----------
const dayNum = (d) => { const [y, m, dd] = String(d).split('-').map(Number); return Date.UTC(y, m - 1, dd) / 864e5; };
/** 同一天里按时间排（不知道时间的排在最后），再按创建时间 */
const byTime = (a, b) => (a.time && b.time ? (a.time < b.time ? -1 : a.time > b.time ? 1 : 0) : a.time ? -1 : b.time ? 1 : 0) || (a.createdAt || 0) - (b.createdAt || 0);
/** 搜日期：页面上写的日期（2026年11月4日 · 凌晨2:58 / Nov 4, 2026）、ISO 的 2026-11-04、11月4日 */
function dateHit(e, q, lang) {
  const s = q.toLowerCase();
  return [fmtEntryDate(e, lang), e.date, fmtDate(e.date, 'zh-Hans', { year: false }), fmtDate(e.date, lang, { year: false })].some(x => str(x).toLowerCase().includes(s));
}
export const MOVE_NEAR_DAYS = 3, MOVE_RECENT = 20, MOVE_FOUND_MAX = 50;
/**
 * 「移到…」的候选：entries = 没删除的条目（ctx.entries()，永久删除了的不在里面）去掉这一条。每一行 { entry, has }（has：那条已经有这段录音，不能选）
 *   有搜索词 → { query: true, found: 找到几条, rows: 最多 50 条，新的在前 }：原话、背景、草稿、录音名（search.js），或者日期
 *   没有 → { query: false, sections: [{ key: 'sameDay' | 'nearby' | 'recent', rows }]（空的不给）}：同一天（按时间）、前后 3 天（近的在前）、最近的 20 条；一条只出现一次
 */
export function moveTargets(entries, src, sha, { q = '', lang = 'zh-Hans', speakers } = {}) {
  const clip = arr(src && src.audio).find(a => a.sha256 === sha) || { sha256: sha };
  const cands = arr(entries).filter(e => live(e) && e.id !== (src && src.id));
  const row = (e) => ({ entry: e, has: arr(e.audio).some(a => sameClip(a, clip)) });
  const query = str(q).trim();
  if (query) {
    const hit = cands.filter(e => matchEntry(e, query, speakers) || dateHit(e, query, lang)).sort(byNewest);
    return { query: true, found: hit.length, rows: hit.slice(0, MOVE_FOUND_MAX).map(row) };
  }
  const seen = new Set(), d0 = dayNum(src.date), take = (list) => { for (const e of list) seen.add(e.id); return list.map(row); };
  const sameDay = take(cands.filter(e => e.date === src.date).sort(byTime));
  const dist = (e) => Math.abs(dayNum(e.date) - d0);
  const nearby = take(cands.filter(e => !seen.has(e.id) && dist(e) <= MOVE_NEAR_DAYS).sort((a, b) => dist(a) - dist(b) || (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || byTime(a, b)));
  const recent = take(cands.filter(e => !seen.has(e.id)).sort(byNewest).slice(0, MOVE_RECENT));
  return { query: false, sections: [['sameDay', sameDay], ['nearby', nearby], ['recent', recent]].filter(([, rows]) => rows.length).map(([key, rows]) => ({ key, rows })) };
}

/**
 * 「单独成一条」的日期时间：这段有开始的时刻（App 里录的、床头模式留下的）→ 按它（timeSource 'recorder'）；
 * 不然录音文件头里的录音时间（at：Date | 毫秒，调用方读好的），和这条差不到一天才用（timeSource 'mp4'）；都没有 → 这条的日期、不知道时间
 */
export function splitOffFields(src, clip, { at = null } = {}) {
  const tz = (src && src.tz) || systemTz();
  if (clip && Number.isFinite(clip.startedAt)) return recTimeFields(clip.startedAt, tz);
  const ms = at instanceof Date ? at.getTime() : Number(at);
  const p = Number.isFinite(ms) && ms > 0 ? localParts(ms, tz || undefined) : null;
  if (p && Math.abs(dayNum(p.date) - dayNum(src.date)) <= 1) return { date: p.date, time: p.time, recordedAt: new Date(ms).toISOString(), tz, timeSource: 'mp4' };
  return { date: src.date, time: null, recordedAt: null, tz: (src && src.tz) || null, timeSource: null };
}
