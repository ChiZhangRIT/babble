// 剪辑、移动录音改数据的那几步（core/clipOps.js）和它们在 state.js / store.js / purge.js 里的样子：
// 剪辑保存（新的放在原来的位置、原来的进「移除的录音」带 editedInto、撤销）、移到另一条 / 单独成一条（这条留一条看不见的 movedTo 记录、
// 那条 addedAt = 现在、草稿跟过去、这条空了可以一起删）、移动的撤销、和还没同步的设备合并（剪好的不会掉出来、移走的丢了会出现）、
// 放回去去掉记号、看不见的记录不自动永久删除、移过去以后在那边剪辑 / 移除 / 永久删除。
// 全是编的数据（仓库是公开的）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyClipEdit, moveClip, undoMove, leavesEmpty, canSplitOff, withoutPart, moveTargets, splitOffFields } from '../src/core/clipOps.js';
import * as state from '../src/core/state.js';
import {
  blankState, normalizeState, normalizeEntry, mergeStates, canon, makeEntry, removedClips, trashKeys, claimShas, goneShas, hiddenMove, movedUpstream,
  restoreRemovedRecord, restoreAudio, purgeRemovedRecord, trackRemoved, live,
} from '../src/core/store.js';
import { createPurger } from '../src/core/purge.js';
import { deletedEntries, trashCount, sharedCount, purgeShaCounts } from '../src/views/deleted.js';
import { fakeStorage } from './helpers/dom.mjs';

const sha = c => c.repeat(64);
const A = sha('a'), B = sha('b'), C = sha('c'), N1 = sha('1'), N2 = sha('2');
const DAY = 864e5;
const clip = (s, extra = {}) => ({ sha256: s, mime: 'audio/mp4', bytes: 10, durationSec: 4, origName: '', addedAt: 1000, ...extra });
const raw = (id) => state.getState().data.entries[id];
const shas = (e) => (e.audio || []).map(a => a.sha256);
const rems = (e) => (e.removedAudio || []).map(a => a.sha256);
function fresh(entries) {
  state.load({ storage: null });
  state.mutate(s => { for (const e of entries) s.data.entries[e.id] = makeEntry(e, 1000); });
}
const out = (s, uses, extra = {}) => ({ changed: true, sha: s, item: clip(s, { addedAt: Date.now(), editedFrom: uses.map(u => ({ sha256: u, from: 0, to: 1 })), ...extra }), uses, anchor: uses[0] });
const same = (s) => ({ changed: false, sha: s, item: null, uses: [s], anchor: s });

// ---------- 剪辑保存 ----------
test('剪辑保存：剪好的放在原来那段的位置，原来的进「移除的录音」（editedInto），最近删除里列出来；撤销 → 原来的回来，剪好的进「移除的录音」', () => {
  fresh([{ id: 'e', date: '2026-11-04', audio: [clip(A, { name: '第一段' }), clip(B), clip(C)] }]);
  const r = state.mutate(s => applyClipEdit(s, { entryId: 'e', outs: [same(A), out(N1, [B]), out(N2, [B]), same(C)], dropped: [] }), { undoLabel: '录音剪辑好了。' });
  assert.deepEqual(r, { ok: true, added: [N1, N2], removed: [B] });
  const e = raw('e');
  assert.deepEqual(shas(e), [A, N1, N2, C]);
  assert.equal(e.audio[0].name, '第一段');
  assert.deepEqual(rems(e), [B]);
  assert.deepEqual(e.removedAudio[0].editedInto, [N1, N2]);
  assert.ok(e.removedAudio[0].removedAt >= e.audio[1].addedAt);
  assert.deepEqual(removedClips(state.getState()).map(x => x.item.sha256), [B]);
  assert.ok(trashKeys(state.getState()).has('c:e:' + B));
  assert.equal(state.peekUndo(), '录音剪辑好了。');
  assert.equal(state.undo(), '录音剪辑好了。');
  const u = raw('e');
  assert.deepEqual(shas(u), [A, B, C]);
  assert.ok(u.audio[1].restoredAt > 0, '放回来的盖 restoredAt：别的设备上的那次移除盖不过它');
  assert.equal(u.audio[1].editedInto, undefined, '放回 audio 不带记号');
  assert.deepEqual(rems(u).sort(), [N1, N2].sort(), '剪好的进「移除的录音」：剪辑本身也找得回来');
});

test('剪辑保存：合并两段 → 一段（放在第一段的位置），两段原来的都进「移除的录音」；草稿的字接成一段；整段删掉的那段（dropped）也进去', () => {
  const draft = { text: '一\n\n二', source: 'whisper-base@Mac', parts: [{ sha256: A, text: '一' }, { sha256: B, text: '二' }] };
  fresh([{ id: 'e', date: '2026-11-04', audio: [clip(A), clip(B), clip(C)], draft }]);
  state.mutate(s => applyClipEdit(s, { entryId: 'e', outs: [out(N1, [A, B]), same(C)], dropped: [] }));
  const e = raw('e');
  assert.deepEqual(shas(e), [N1, C]);
  assert.deepEqual(rems(e).sort(), [A, B].sort());
  assert.deepEqual(e.draft.parts, [{ sha256: N1, text: '一\n\n二' }]);
  assert.equal(e.draft.text, '一\n\n二');
  // 合并以后只留了 C（没改）、A 整段删掉了
  fresh([{ id: 'f', date: '2026-11-04', audio: [clip(A), clip(C)] }]);
  state.mutate(s => applyClipEdit(s, { entryId: 'f', outs: [same(C)], dropped: [A] }));
  assert.deepEqual([shas(raw('f')), rems(raw('f'))], [[C], [A]]);
  assert.deepEqual(raw('f').removedAudio[0].editedInto, []);
});

test('剪辑保存：条目删除了 / 永久删除了 → gone；要换掉的那段期间被别的设备移除了 → changed；数据一点不变', () => {
  fresh([{ id: 'e', date: '2026-11-04', audio: [clip(A)] }, { id: 'd', date: '2026-11-04', audio: [clip(B)], deleted: true, deletedAt: 1000 }]);
  const before = canon(state.getState());
  assert.deepEqual(state.mutate(s => applyClipEdit(s, { entryId: 'e', outs: [out(N1, [B])], dropped: [] })), { ok: false, why: 'changed' });
  assert.deepEqual(state.mutate(s => applyClipEdit(s, { entryId: 'd', outs: [out(N1, [B])], dropped: [] })), { ok: false, why: 'gone' });
  assert.deepEqual(state.mutate(s => applyClipEdit(s, { entryId: 'nope', outs: [], dropped: [] })), { ok: false, why: 'gone' });
  assert.equal(canon(state.getState()), before);
  assert.equal(state.peekUndo(), null);
});

// ---------- 移动 ----------
test('移到另一条：这条拿掉、留一条看不见的 movedTo 记录（最近删除里不列、不算数、不在 trashKeys 里；claimShas 照样有）；那条 addedAt = 现在；按开始时刻插进去', () => {
  fresh([
    { id: 's', date: '2026-11-04', text: '有字', audio: [clip(A, { startedAt: 5000, name: '02:58' }), clip(B)] },
    { id: 't', date: '2026-11-04', audio: [clip(C, { startedAt: 9000 })] },
  ]);
  const now = Date.now();
  const r = state.mutate(s => moveClip(s, { srcId: 's', sha: A, dstId: 't', now }));
  assert.equal(r.ok, true);
  assert.deepEqual([shas(raw('s')), shas(raw('t'))], [[B], [A, C]], '两段都有开始的时刻：按时刻排');
  assert.equal(raw('t').audio[0].addedAt, now);
  assert.equal(raw('t').audio[0].name, '02:58', '名字、开始时刻跟着走');
  const rec = raw('s').removedAudio[0];
  assert.deepEqual([rec.sha256, rec.movedTo], [A, 't']);
  assert.equal(hiddenMove(state.getState(), 's', rec), true);
  assert.deepEqual(removedClips(state.getState()), []);
  assert.equal(trashKeys(state.getState()).has('c:s:' + A), false, '看不见的时候不算 30 天：不会自动永久删除');
  assert.ok(claimShas(state.getState()).has(A));
  const S = state.getState(), ctx = { state: S, removedClips: () => removedClips(S) };
  assert.equal(trashCount(ctx), 0);
  // 那条后来删除了：这段不在没删除的条目里了 → 这条的记录出现在最近删除（也开始算 30 天）
  state.mutate(s => { s.data.entries.t = { ...s.data.entries.t, deleted: true }; });
  assert.deepEqual(removedClips(state.getState()).map(x => x.item.sha256), [A]);
  assert.ok(trashKeys(state.getState()).has('c:s:' + A));
  // 那条已经有这段 → 不移；那条不在了 → 不移
  fresh([{ id: 's', date: '2026-11-04', audio: [clip(A)] }, { id: 't', date: '2026-11-04', audio: [clip(B, { srcSha256: A })] }]);
  assert.deepEqual(state.mutate(s => moveClip(s, { srcId: 's', sha: A, dstId: 't' })), { ok: false, why: 'has' });
  assert.deepEqual(state.mutate(s => moveClip(s, { srcId: 's', sha: A, dstId: 'nope' })), { ok: false, why: 'dstGone' });
  assert.deepEqual(state.mutate(s => moveClip(s, { srcId: 's', sha: C, dstId: 't' })), { ok: false, why: 'srcGone' });
});

test('移动：草稿里这段转出的字跟过去（这条的没改过就重新拼、改过的不动；那条接在后面或按顺序拼）；这条空了 → 可以一起删（进最近删除，不是丢掉的）', () => {
  const d = { text: '一\n\n二', source: 'whisper-base@Mac', at: 5, parts: [{ sha256: A, text: '一' }, { sha256: B, text: '二' }] };
  fresh([{ id: 's', date: '2026-11-04', audio: [clip(A), clip(B)], draft: d }, { id: 't', date: '2026-11-03', audio: [clip(C)], draft: { text: '手写的草稿', source: 'paste' } }]);
  state.mutate(s => moveClip(s, { srcId: 's', sha: A, dstId: 't' }));
  assert.deepEqual([raw('s').draft.text, raw('s').draft.parts], ['二', [{ sha256: B, text: '二' }]]);
  assert.equal(raw('t').draft.text, '手写的草稿\n\n一', '那条的草稿改过：接在后面');
  // 这条改过草稿：只去掉那一段的记录，字不动
  assert.deepEqual(withoutPart({ ...d, text: '改过的' }, A), { ...d, text: '改过的', parts: [{ sha256: B, text: '二' }] });
  // 这条只有这一段、草稿是它转出的：移走以后就空了
  fresh([{ id: 's', date: '2026-11-04', audio: [clip(A)], draft: { text: '一', source: 'w', parts: [{ sha256: A, text: '一' }] } }, { id: 't', date: '2026-11-04', audio: [] }]);
  assert.equal(leavesEmpty(raw('s'), A), true);
  assert.equal(canSplitOff(raw('s'), A), false, '只有这一段、没有字：单独成一条就是一模一样的一条');
  assert.equal(leavesEmpty({ ...raw('s'), note: '背景' }, A), false);
  const r = state.mutate(s => moveClip(s, { srcId: 's', sha: A, dstId: 't', deleteSrc: true }));
  assert.equal(r.receipt.deletedSrc, true);
  assert.equal(raw('s').deleted, true);
  assert.equal(raw('s').draft, null);
  assert.deepEqual(deletedEntries(state.getState()).map(e => e.id), ['s'], '用户选了删掉：在最近删除里');
  assert.deepEqual(raw('t').draft.parts, [{ sha256: A, text: '一' }]);
});

test('单独成一条：新的一条待整理，只有这段；时间按开始的时刻 / 文件里的录音时间（差不到一天才用）/ 这条的日期；备忘录的来源不带过去', () => {
  const tz = 'Asia/Shanghai';
  const src = makeEntry({ id: 's', date: '2026-11-04', tz, source: { kind: 'apple-notes', noteId: 'n1' }, audio: [clip(A, { startedAt: Date.UTC(2026, 10, 3, 18, 58) }), clip(B)] }, 1000);
  assert.deepEqual(splitOffFields(src, src.audio[0]), { date: '2026-11-04', time: '02:58', recordedAt: '2026-11-03T18:58:00.000Z', tz, timeSource: 'recorder' });
  assert.deepEqual(splitOffFields(src, src.audio[1], { at: new Date(Date.UTC(2026, 10, 4, 13, 5)) }), { date: '2026-11-04', time: '21:05', recordedAt: '2026-11-04T13:05:00.000Z', tz, timeSource: 'mp4' });
  assert.deepEqual(splitOffFields(src, src.audio[1], { at: Date.UTC(2026, 10, 9) }), { date: '2026-11-04', time: null, recordedAt: null, tz, timeSource: null }, '差太多：不用');
  fresh([src]);
  const r = state.mutate(s => moveClip(s, { srcId: 's', sha: B, dstId: null, fields: splitOffFields(src, src.audio[1]) }));
  const n = raw(r.receipt.dstId);
  assert.equal(r.receipt.created, true);
  assert.deepEqual([n.status, n.text, shas(n), n.source, n.date], ['inbox', '', [B], { kind: 'app' }, '2026-11-04']);
  assert.equal(raw('s').removedAudio[0].movedTo, n.id);
  assert.deepEqual(removedClips(state.getState()), []);
});

test('撤销移动：放回原来的位置和样子（草稿也是）；新建的那条整条丢掉（不进最近删除）；那条期间又拿掉了这段 → 撤销不了、不改数据', () => {
  const d = { text: '一\n\n二', source: 'w', parts: [{ sha256: A, text: '一' }, { sha256: B, text: '二' }] };
  fresh([{ id: 's', date: '2026-11-04', audio: [clip(A), clip(B)], draft: d }, { id: 't', date: '2026-11-04', audio: [clip(C)] }]);
  const before = { s: raw('s'), t: raw('t') };
  const { receipt } = state.mutate(s => moveClip(s, { srcId: 's', sha: A, dstId: 't' }));
  assert.deepEqual(state.mutate(s => undoMove(s, receipt)), { ok: true });
  assert.deepEqual(shas(raw('s')), [A, B]);
  assert.equal(canon(raw('s').draft), canon(before.s.draft));
  assert.ok(raw('s').audio[0].restoredAt > 0);
  assert.deepEqual(shas(raw('t')), [C]);
  assert.equal(raw('t').draft, null);
  assert.deepEqual(removedClips(state.getState()), [], '两边的记录都看不见（这条用着它）');
  // 单独成一条再撤销：新的那条丢掉
  const r2 = state.mutate(s => moveClip(s, { srcId: 's', sha: B, dstId: null, fields: {} }));
  state.mutate(s => undoMove(s, r2.receipt));
  const n = raw(r2.receipt.dstId);
  assert.deepEqual([n.deleted, n.discarded, n.audio.length], [true, true, 0]);
  assert.deepEqual(deletedEntries(state.getState()).map(e => e.id), []);
  assert.deepEqual(shas(raw('s')), [A, B]);
  // 删掉了空的这条再撤销：这条恢复
  fresh([{ id: 's', date: '2026-11-04', audio: [clip(A)] }, { id: 't', date: '2026-11-04', audio: [] }]);
  const r3 = state.mutate(s => moveClip(s, { srcId: 's', sha: A, dstId: 't', deleteSrc: true }));
  assert.equal(raw('s').deleted, true);
  state.mutate(s => undoMove(s, r3.receipt));
  assert.deepEqual([raw('s').deleted, shas(raw('s')), shas(raw('t'))], [undefined, [A], []]);
  // 那条后来又把它拿掉了：撤销不了
  fresh([{ id: 's', date: '2026-11-04', audio: [clip(A), clip(B)] }, { id: 't', date: '2026-11-04', audio: [] }]);
  const r4 = state.mutate(s => moveClip(s, { srcId: 's', sha: A, dstId: 't' }));
  state.mutate(s => { s.data.entries.t = { ...s.data.entries.t, audio: [] }; });
  const snap = canon(state.getState());
  assert.deepEqual(state.mutate(s => undoMove(s, r4.receipt)), { ok: false });
  assert.equal(canon(state.getState()), snap);
});

// ---------- 同步 ----------
test('同步：还没同步的设备后来改了这条 → 这段不会回到这条；改了那条（把它弄丢了）→ 这条的记录出现在最近删除，能放回去', () => {
  fresh([{ id: 's', date: '2026-11-04', text: '这条', audio: [clip(A), clip(B)] }, { id: 't', date: '2026-11-04', text: '那条', audio: [clip(C)] }]);
  const stale = structuredClone(state.getState());                 // 别的设备：还没收到移动
  state.mutate(s => moveClip(s, { srcId: 's', sha: A, dstId: 't' }));
  const moved = structuredClone(state.getState());
  // 旧设备改了这条的原话（整条比这边新）
  const s1 = structuredClone(stale);
  s1.data.entries.s = normalizeEntry({ ...s1.data.entries.s, text: '旧设备改的', updatedAt: Date.now() + 5000 }, 's');
  const m1 = mergeStates(moved, s1);
  assert.deepEqual(shas(m1.data.entries.s), [B], '移走的那段不回来');
  assert.deepEqual(shas(m1.data.entries.t), [C, A]);
  assert.equal(m1.data.entries.s.text, '旧设备改的');
  // 旧设备改了那条（整条比这边新，没有这段）：那条丢了它，这条的记录看得见了
  const s2 = structuredClone(stale);
  s2.data.entries.t = normalizeEntry({ ...s2.data.entries.t, text: '旧设备改的', updatedAt: Date.now() + 5000 }, 't');
  const m2 = mergeStates(moved, s2);
  assert.deepEqual(shas(m2.data.entries.t), [C]);
  assert.deepEqual(removedClips(m2).map(x => [x.entryId, x.item.sha256]), [['s', A]], '没丢：在这条的最近删除里');
  assert.ok(claimShas(m2).has(A));
  // 放回去：记号去掉
  const back = restoreRemovedRecord(m2.data.entries.s, A);
  assert.deepEqual(shas(back), [B, A]);
  assert.equal(back.audio[1].movedTo, undefined);
});

test('记号：audio 里不带 movedTo / editedInto（整理时去掉）；「恢复这个版本」放回来的也去掉；永久删除看不见的记录只在这一条留记号，那条照样在用', () => {
  const e = normalizeEntry({ id: 'x', date: '2026-11-04', updatedAt: 5, audio: [clip(A, { movedTo: 't', editedInto: [B] })] }, 'x');
  assert.deepEqual(Object.keys(e.audio[0]).includes('movedTo') || Object.keys(e.audio[0]).includes('editedInto'), false);
  const cur = normalizeEntry({ id: 'x', date: '2026-11-04', updatedAt: 5, audio: [], removedAudio: [clip(A, { removedAt: 4, editedInto: [B] })] }, 'x');
  const r = restoreAudio(cur, [clip(A)], { now: 99 });
  assert.equal(r.audio[0].editedInto, undefined);
  // 看不见的移动记录 30 天后永久删除：记号只在这一条，那条还在用 → 不算「确实没了」
  fresh([{ id: 's', date: '2026-11-04', audio: [clip(A), clip(B)] }, { id: 't', date: '2026-11-04', audio: [] }]);
  state.mutate(s => moveClip(s, { srcId: 's', sha: A, dstId: 't' }));
  const rec = raw('s').removedAudio[0];
  state.mutate(s => { s.data.entries.s = purgeRemovedRecord(s.data.entries.s, [{ sha256: A, removedAt: rec.removedAt }]); });
  assert.deepEqual(raw('s').gone.map(g => g.sha256), [A]);
  assert.deepEqual(shas(raw('t')), [A]);
  assert.equal(goneShas(state.getState()).has(A), false);
});

test('看不见的移动记录不会 30 天后被自动永久删除（不留记号）；那边丢了这段（还没同步的设备改了那条）以后才出现，从这台设备第一次看到算 30 天', () => {
  const T0 = Date.UTC(2026, 10, 20, 8);
  const clock = { t: T0 };
  const box = { S: blankState() };
  const p = createPurger({ getState: () => box.S, mutate: (fn) => { const r = fn(box.S); box.S = normalizeState(box.S); return r; }, storage: fakeStorage(), enabled: true, now: () => clock.t });
  box.S.data.entries.s = makeEntry({ id: 's', date: '2026-11-04', text: '这条', audio: [clip(A), clip(B)] }, T0);
  box.S.data.entries.t = makeEntry({ id: 't', date: '2026-11-04', text: '那条', audio: [clip(C)] }, T0);
  box.S = normalizeState(box.S);
  const stale = structuredClone(box.S);                         // iPad：从这时起没同步过
  moveClip(box.S, { srcId: 's', sha: A, dstId: 't', now: T0 });
  box.S = normalizeState(box.S);
  p.ensureTrashSince();
  assert.deepEqual(p.autoPurge(), { n: 0 });
  clock.t = T0 + 31 * DAY;
  assert.deepEqual(p.autoPurge(), { n: 0 }, '一个月以后也不删：那条还在用它');
  assert.deepEqual([rems(box.S.data.entries.s), box.S.data.entries.s.gone], [[A], undefined]);
  // iPad 离线时改过「那条」的原话（比移动晚），第 31 天才同步：那条丢了这段 → 这条的记录出现，没丢
  const ipad = structuredClone(stale);
  ipad.data.entries.t = normalizeEntry({ ...ipad.data.entries.t, text: '那条（iPad 上改的）', updatedAt: T0 + 2 * DAY }, 't');
  box.S = mergeStates(box.S, ipad);
  assert.deepEqual(shas(box.S.data.entries.t), [C]);
  assert.deepEqual(removedClips(box.S).map(x => [x.entryId, x.item.sha256]), [['s', A]]);
  assert.ok(claimShas(box.S).has(A));
  assert.equal(goneShas(box.S).has(A), false);
  assert.deepEqual(p.autoPurge(), { n: 0 }, '刚出现：从现在算 30 天，不是从移动那天');
  clock.t += 29 * DAY;
  assert.deepEqual(p.autoPurge(), { n: 0 });
  clock.t += 2 * DAY;
  assert.deepEqual(p.autoPurge(), { n: 1 });
  assert.equal(goneShas(box.S).has(A), true);
});

test('移过去、删掉空了的这条；30 天后这条被自动永久删除：墓碑不给移走的那段留记号——那条后来被还没同步的设备弄丢了这段，它还是「没有梦话在用的录音」，不会哪儿都删掉', () => {
  const T0 = Date.UTC(2026, 10, 20, 8);
  const clock = { t: T0 };
  const box = { S: blankState() };
  const p = createPurger({ getState: () => box.S, mutate: (fn) => { const r = fn(box.S); box.S = normalizeState(box.S); return r; }, storage: fakeStorage(), enabled: true, now: () => clock.t });
  box.S.data.entries.s = makeEntry({ id: 's', date: '2026-11-04', audio: [clip(A)] }, T0);
  box.S.data.entries.t = makeEntry({ id: 't', date: '2026-11-04', text: '那条', audio: [clip(C)] }, T0);
  box.S = normalizeState(box.S);
  const stale = structuredClone(box.S);
  moveClip(box.S, { srcId: 's', sha: A, dstId: 't', deleteSrc: true, now: T0 });
  box.S = normalizeState(box.S);
  assert.equal(box.S.data.entries.s.deleted, true);
  p.ensureTrashSince();
  assert.deepEqual(p.autoPurge(), { n: 0 });
  clock.t = T0 + 31 * DAY;
  assert.deepEqual(p.autoPurge(), { n: 1 }, '删除了的这条照样 30 天后永久删除');
  assert.equal(box.S.data.entries.s.purged, true);
  assert.deepEqual(box.S.data.entries.s.gone, [], '不给移走的那段留记号');
  const ipad = structuredClone(stale);
  ipad.data.entries.t = normalizeEntry({ ...ipad.data.entries.t, text: '那条（iPad 上改的）', updatedAt: T0 + 2 * DAY }, 't');
  box.S = mergeStates(box.S, ipad);
  assert.deepEqual(shas(box.S.data.entries.t), [C]);
  assert.equal(goneShas(box.S).has(A), false, '没有记号：不会从各台设备、仓库里删掉（没有梦话在用的录音里找得到）');
});

test('移过去以后在那条剪辑（或移除）这段：最近删除里只有那条的一项（这条的移动记录跟着它，不重复）；那边永久删除时这条的记录一起删，录音真的删掉', () => {
  const N = sha('9');
  fresh([{ id: 's', date: '2026-11-04', text: '这条', audio: [clip(A), clip(B)] }, { id: 't', date: '2026-11-04', text: '那条', audio: [] }]);
  state.mutate(s => moveClip(s, { srcId: 's', sha: A, dstId: 't' }));
  state.mutate(s => applyClipEdit(s, { entryId: 't', outs: [out(N, [A])], dropped: [] }));
  let S = state.getState();
  assert.deepEqual(removedClips(S).map(x => [x.entryId, x.item.sha256, !!x.item.editedInto]), [['t', A, true]]);
  assert.deepEqual([...trashKeys(S).keys()], ['c:t:' + A]);
  assert.equal(hiddenMove(S, 's', raw('s').removedAudio[0]), true);
  // 确认框：「别的梦话也在用」不算这条的移动记录（会一起删）
  assert.equal(sharedCount(S, 't', A), 0);
  assert.deepEqual(purgeShaCounts(S, [], [{ id: 't', sha256: A, removedAt: raw('t').removedAudio[0].removedAt }]), { shared: 0, goes: 1 });
  // 永久删除那条里的这一项：这条的移动记录一起删
  const box = { get S() { return state.getState(); } };
  const p = createPurger({ getState: () => box.S, mutate: (fn, o) => state.mutate(fn, o), storage: fakeStorage(), enabled: true });
  const r = p.purgeClips([{ id: 't', sha256: A, removedAt: raw('t').removedAudio[0].removedAt }]);
  assert.deepEqual(r, { done: [{ id: 't', sha256: A }], changed: [] }, '只报用户点的那一项');
  S = state.getState();
  assert.deepEqual([rems(raw('s')), rems(raw('t'))], [[], []]);
  assert.deepEqual([raw('s').gone.map(g => g.sha256), raw('t').gone.map(g => g.sha256)], [[A], [A]]);
  assert.deepEqual(removedClips(S), [], '不会冒出来');
  assert.equal(goneShas(S).has(A), true, '录音真的删掉');
  assert.equal(claimShas(S).has(N), true);
  // 移除（不是剪辑）也一样；放回那条 → 这条的记录照样看不见
  fresh([{ id: 's', date: '2026-11-04', text: '这条', audio: [clip(A), clip(B)] }, { id: 't', date: '2026-11-04', text: '那条', audio: [clip(C)] }]);
  state.mutate(s => moveClip(s, { srcId: 's', sha: A, dstId: 't' }));
  state.mutate(s => { s.data.entries.t = { ...s.data.entries.t, audio: s.data.entries.t.audio.filter(a => a.sha256 !== A) }; });
  assert.deepEqual(removedClips(state.getState()).map(x => [x.entryId, x.item.sha256]), [['t', A]]);
  state.mutate(s => { s.data.entries.t = restoreRemovedRecord(s.data.entries.t, A); });
  assert.deepEqual([shas(raw('t')), removedClips(state.getState())], [[C, A], []]);
});

test('移了几次（这条 → 那条 → 第三条）：只列最后一站的；最后一站弄丢了 → 上一站的出现，再往上的不出现；绕回来的（几台设备同时移来移去）都列出来', () => {
  fresh([{ id: 'a', date: '2026-11-04', text: '一', audio: [clip(A), clip(B)] }, { id: 'b', date: '2026-11-04', text: '二' }, { id: 'c', date: '2026-11-04', text: '三' }]);
  state.mutate(s => moveClip(s, { srcId: 'a', sha: A, dstId: 'b' }));
  state.mutate(s => moveClip(s, { srcId: 'b', sha: A, dstId: 'c' }));
  assert.deepEqual(removedClips(state.getState()), []);
  // 第三条剪辑了它：只有第三条的「剪辑前」
  state.mutate(s => applyClipEdit(s, { entryId: 'c', outs: [out(N1, [A])], dropped: [] }));
  assert.deepEqual(removedClips(state.getState()).map(x => x.entryId), ['c']);
  // 第三条一点痕迹都没有了（还没同步的设备改了它，整条较新）：第二条的出现，第一条的不出现
  const lost = structuredClone(state.getState());
  const { removedAudio, ...c3 } = lost.data.entries.c;
  lost.data.entries.c = normalizeEntry({ ...c3, audio: [], updatedAt: c3.updatedAt + 1 }, 'c');
  assert.deepEqual(removedClips(lost).map(x => [x.entryId, x.item.movedTo]), [['b', 'c']]);
  assert.deepEqual([...trashKeys(lost).keys()], ['c:b:' + A]);
  assert.deepEqual(movedUpstream(lost, [{ id: 'b', sha256: A }]).map(u => u.id), ['a'], '第二条的永久删除时第一条的跟着删');
  // 绕回来：a 说移到了 b、b 说移到了 a，哪儿都没在用 → 两条都列出来（不会两条都看不见）
  const s2 = normalizeState({ data: { entries: {
    a: { id: 'a', date: '2026-11-04', updatedAt: 9, audio: [], removedAudio: [clip(A, { removedAt: 5, movedTo: 'b' })] },
    b: { id: 'b', date: '2026-11-04', updatedAt: 9, audio: [], removedAudio: [clip(A, { removedAt: 6, movedTo: 'a' })] } } } });
  assert.deepEqual(removedClips(s2).map(x => x.entryId).sort(), ['a', 'b']);
});

test('同步：一台设备剪辑了这段，另一台还没收到就改了这条（较新）→ 剪好的留在这条里（原来那段的位置），原来的在最近删除；两个方向、再合并都不变', () => {
  const T0 = Date.UTC(2026, 10, 4, 7);
  const base = normalizeState({ data: { entries: { e: makeEntry({ id: 'e', date: '2026-11-04', text: '', audio: [clip(C), clip(A, { name: '下雨了' }), clip(B)] }, T0) } } });
  const edited = structuredClone(base);                                   // iPhone：把 A 剪成 N1、N2（t1）
  const n1 = clip(N1, { addedAt: T0 + 60e3, editedFrom: [{ sha256: A, from: 0, to: 1.5 }] }), n2 = clip(N2, { addedAt: T0 + 60e3, editedFrom: [{ sha256: A, from: 1.5, to: 4 }] });
  applyClipEdit(edited, { entryId: 'e', outs: [same(C), { changed: true, sha: N1, item: n1, uses: [A], anchor: A }, { changed: true, sha: N2, item: n2, uses: [A], anchor: A }, same(B)], dropped: [] }, T0 + 60e3);
  edited.data.entries.e = normalizeEntry({ ...edited.data.entries.e, updatedAt: T0 + 60e3 }, 'e');
  const check = (other, label) => {
    const m1 = mergeStates(edited, other), m2 = mergeStates(other, edited), e = m1.data.entries.e;
    assert.equal(canon(m1), canon(m2), label + '：和顺序无关');
    assert.deepEqual(shas(e), [C, N1, N2, B], label + '：剪好的在原来那段的位置');
    assert.deepEqual(rems(e), [A], label);
    assert.ok(claimShas(m1).has(N1) && claimShas(m1).has(N2));
    assert.deepEqual(removedClips(m1).map(x => x.item.sha256), [A]);
    for (const x of [edited, other]) assert.equal(canon(mergeStates(m1, x)), canon(m1), label + '：再和其中一份合并不变');
    return e;
  };
  // 另一台手机在编辑页改了原话（audio 还是 [C, A, B]，时间更晚）
  const texted = structuredClone(base);
  texted.data.entries.e = normalizeEntry({ ...texted.data.entries.e, text: '“我要吃草莓”', updatedAt: T0 + 90e3 }, 'e');
  assert.equal(check(texted, '改了原话').text, '“我要吃草莓”');
  // 另一台手机（还没收到剪辑）把 A 移除了（更晚）：剪好的照样留着，A 在最近删除
  const removed = structuredClone(base);
  removed.data.entries.e = normalizeEntry(trackRemoved(removed.data.entries.e, { ...removed.data.entries.e, audio: [clip(C), clip(B)], updatedAt: T0 + 90e3 }, T0 + 90e3), 'e');
  const e2 = mergeStates(edited, removed).data.entries.e;
  assert.deepEqual([shas(e2), rems(e2)], [[C, B, N1, N2], [A]], '那边不知道 A 在哪儿：剪好的接在后面');
  assert.equal(canon(mergeStates(removed, edited)), canon(mergeStates(edited, removed)));
  // 剪辑这边较新（另一台的修改更早）：本来就没问题
  const older = structuredClone(base);
  older.data.entries.e = normalizeEntry({ ...older.data.entries.e, text: '“早一点改的”', updatedAt: T0 + 30e3 }, 'e');
  assert.deepEqual(shas(mergeStates(edited, older).data.entries.e), [C, N1, N2, B]);
  // 剪好的后来在剪辑那台上移除了：照样在「移除的录音」里，不回到 audio
  const later = structuredClone(edited);
  later.data.entries.e = normalizeEntry(trackRemoved(later.data.entries.e, { ...later.data.entries.e, audio: [clip(C), n1, clip(B)], updatedAt: T0 + 70e3 }, T0 + 70e3), 'e');
  const e3 = mergeStates(later, texted).data.entries.e;
  assert.deepEqual([shas(e3), rems(e3).sort()], [[C, N1, B], [A, N2].sort()]);
});

// ---------- 移到哪条 ----------
test('移到哪条：同一天（按时间，不知道时间的在后）、前后 3 天（近的在前）、最近的 20 条，一条只出现一次；已经有这段的标出来；搜原话、录音名、日期', () => {
  const sp = { nn: { name: 'NN', emoji: 'x', aliases: [] }, me: { name: '', emoji: 'y', aliases: [] } };
  const E = (id, date, time, extra = {}) => makeEntry({ id, date, time, ...extra }, 1000);
  const src = E('s', '2026-11-04', '03:00', { audio: [clip(A)] });
  const list = [src, E('a', '2026-11-04', null), E('b', '2026-11-04', '01:00'), E('c', '2026-11-05', '02:00', { text: '下雨了' }), E('d', '2026-11-01', '02:00'),
    E('e', '2026-10-01', '02:00', { audio: [clip(B, { name: '测试录音' })] }), E('f', '2026-11-03', '04:00', { audio: [clip(A)] }), { ...E('g', '2026-11-04', '05:00'), deleted: true }];
  const r = moveTargets(list, src, A, { speakers: sp });
  assert.equal(r.query, false);
  assert.deepEqual(r.sections.map(s => [s.key, s.rows.map(x => x.entry.id)]), [['sameDay', ['b', 'a']], ['nearby', ['f', 'c', 'd']], ['recent', ['e']]]);
  assert.equal(r.sections[1].rows[0].has, true, 'f 已经有这段录音');
  assert.deepEqual(moveTargets(list, src, A, { q: '下雨', speakers: sp }).rows.map(x => x.entry.id), ['c']);
  assert.deepEqual(moveTargets(list, src, A, { q: '測試錄音', speakers: sp }).rows.map(x => x.entry.id), ['e'], '录音名，简繁互通');
  assert.deepEqual(moveTargets(list, src, A, { q: '10月1日', speakers: sp }).rows.map(x => x.entry.id), ['e']);
  assert.deepEqual(moveTargets(list, src, A, { q: '2026-11-01', speakers: sp }).rows.map(x => x.entry.id), ['d']);
  assert.deepEqual(moveTargets(list, src, A, { q: 'Nov 5', lang: 'en', speakers: sp }).rows.map(x => x.entry.id), ['c']);
  assert.deepEqual(moveTargets([src], src, A, { speakers: sp }).sections, []);
});

test('合并出来的条目（mergeStates）里没有看不见的记录跑到 audio 里：live() 照常', () => {
  fresh([{ id: 's', date: '2026-11-04', audio: [clip(A), clip(B)] }, { id: 't', date: '2026-11-04', audio: [] }]);
  state.mutate(s => moveClip(s, { srcId: 's', sha: A, dstId: 't' }));
  const m = mergeStates(state.getState(), state.getState());
  assert.equal(canon(m.data.entries.s), canon(raw('s')));
  assert.equal(live(m).length, 2);
});
