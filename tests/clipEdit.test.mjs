// 剪辑录音的计算部分（core/clipEdit.js）：EDL 的几种剪法、拼声音（接缝没有咔嗒、长度一个样本不差、录音本来的头尾不动）、波形、
// 采样率和内存、新录音的名字 / 开始时刻 / 时长、草稿里转出的字跟着走。声音全是编的（tests/helpers/fakeCodec.mjs 的 tone）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  coalesce, sliceItems, keep, cut, splitAt, join, lengthOf, sourcesOf, resolveItems, isWhole, unchangedOuts, editPlan,
  renderItems, binsOf, dbHeight, peakDb, wantRate, estBytes, pickWorkRate, maxFitSec, outputFields, remapParts, partBase, nightNamed,
  XFADE_SEC, EDGE_FADE_SEC, GAP_FADE_SEC, GAP_SEC, LIMITS, BIN,
} from '../src/core/clipEdit.js';
import { tone } from './helpers/fakeCodec.mjs';

const SR = 24000;
const X = 'a'.repeat(64), Y = 'b'.repeat(64), Z = 'c'.repeat(64);
const f32 = (i16) => Float32Array.from(i16, v => v / 32768);
const whole = (src, n) => [{ src, a: 0, b: n }];
/** 一阶差分最大的绝对值（[from, to)） */
const maxStep = (x, from = 1, to = x.length) => { let m = 0; for (let i = Math.max(1, from); i < to; i++) m = Math.max(m, Math.abs(x[i] - x[i - 1])); return m; };

test('EDL：只留选中的、删掉选中的、分成两段、合并；长度对得上；分开再合回来就是原来那段（看作没改）', () => {
  const A = whole(X, 1000);
  assert.deepEqual(keep(A, 100, 400), [{ src: X, a: 100, b: 400 }]);
  assert.deepEqual(cut(A, 100, 400), [{ src: X, a: 0, b: 100 }, { src: X, a: 400, b: 1000 }]);
  assert.equal(lengthOf(cut(A, 100, 400)), 700);
  const [l, r] = splitAt(A, 300);
  assert.deepEqual([l, r], [[{ src: X, a: 0, b: 300 }], [{ src: X, a: 300, b: 1000 }]]);
  assert.deepEqual(join(l, r, SR), A, '接得上：直接接回一段');
  assert.equal(isWhole(join(l, r, SR), () => 1000), true);
  // 两段不同的录音：中间正好空 0.5 秒
  const m = join(A, whole(Y, 500), SR);
  assert.deepEqual(m, [{ src: X, a: 0, b: 1000 }, { gap: GAP_SEC * SR }, { src: Y, a: 0, b: 500 }]);
  assert.equal(lengthOf(m), 1000 + 12000 + 500);
  assert.deepEqual(sourcesOf(m), [X, Y]);
  // 跨过静音的选中：照样按输出的位置算
  assert.deepEqual(sliceItems(m, 900, 1000 + 12000 + 100), [{ src: X, a: 900, b: 1000 }, { gap: 12000 }, { src: Y, a: 0, b: 100 }]);
  assert.deepEqual(cut(m, 1000, 13000), [{ src: X, a: 0, b: 1000 }, { src: Y, a: 0, b: 500 }], '把静音删掉：两段直接接上（交叉淡化）');
  // 整理：相邻的静音并起来、空的去掉、接得上的并起来
  assert.deepEqual(coalesce([{ gap: 5 }, { gap: 0 }, { gap: 3 }, { src: X, a: 4, b: 4 }, { src: X, a: 0, b: 2 }, { src: X, a: 2, b: 9 }]), [{ gap: 8 }, { src: X, a: 0, b: 9 }]);
  // b = null（到结尾）解码以后换成长度
  assert.deepEqual(resolveItems([{ src: X, a: 0, b: null }, { gap: 3 }], () => 77), [{ src: X, a: 0, b: 77 }, { gap: 3 }]);
});

test('没改的：整段原来的录音、别的输出没用到它；分成两段的两半都算改了；整段删掉的原来那段算在 dropped', () => {
  const len = (s) => ({ [X]: 1000, [Y]: 500 })[s];
  assert.deepEqual(unchangedOuts([{ items: [{ src: X, a: 0, b: null }] }, { items: whole(Y, 500) }], len), [true, true]);
  const [l, r] = splitAt(whole(X, 1000), 300);
  assert.deepEqual(unchangedOuts([{ items: l }, { items: r }], len), [false, false]);
  assert.deepEqual(editPlan([{ items: whole(X, 1000) }, { items: whole(Y, 500) }], [X, Y], len), { same: [true, true], dropped: [], changed: false });
  // 合并以后只留了 Y 的那部分：Y 没改（原来那段），X 整段没了
  const m = join(whole(X, 1000), whole(Y, 500), SR);
  const only = keep(m, 13000, 13500);
  assert.deepEqual(only, whole(Y, 500));
  assert.deepEqual(editPlan([{ items: only }], [X, Y], len), { same: [true], dropped: [X], changed: true });
});

test('拼声音：整段原来的一个样本不差（录音本来的头尾不淡化）；从中间裁的头尾各 5 毫秒淡入淡出', () => {
  const x = f32(tone(SR * 2, 3)), pcmOf = () => x;
  const same = renderItems(whole(X, x.length), pcmOf, SR);
  assert.equal(same.length, x.length);
  for (let i = 0; i < x.length; i++) if (same[i] !== Math.round(x[i] * (x[i] < 0 ? 32768 : 32767))) assert.fail('样本 ' + i);
  const a = 4800, b = 36000, E = EDGE_FADE_SEC * SR;
  const t = renderItems([{ src: X, a, b }], pcmOf, SR);
  assert.equal(t.length, b - a);
  const q = (v) => Math.round(v * (v < 0 ? 32768 : 32767));
  assert.equal(t[E + 10], q(x[a + E + 10]), '淡入以后原样');
  assert.ok(Math.abs(t[0]) <= Math.abs(q(x[a])) / E + 1, '第一个样本几乎是 0');
  assert.ok(Math.abs(t[t.length - 1]) <= Math.abs(q(x[b - 1])) / E + 1);
  assert.equal(t[(b - a) >> 1], q(x[a + ((b - a) >> 1)]));
});

test('拼声音：删掉中间一段：长度 = 原来 − 删掉的；离接缝 10 毫秒以外和原来一样；接缝上没有跳变（交叉淡化）', () => {
  const x = f32(tone(SR * 3, 5)), pcmOf = () => x, q = (v) => Math.round(v * (v < 0 ? 32768 : 32767));
  const x0 = 20000, y0 = 47000, items = cut(whole(X, x.length), x0, y0);
  const out = renderItems(items, pcmOf, SR);
  assert.equal(out.length, x.length - (y0 - x0));
  const H = XFADE_SEC * SR / 2;
  for (let i = 0; i < x0 - H; i++) if (out[i] !== q(x[i])) assert.fail('接缝前 ' + i);
  for (let i = x0 + H; i < out.length; i++) if (out[i] !== q(x[i - x0 + y0])) assert.fail('接缝后 ' + i);
  // 没有交叉淡化的话接缝上会跳一大下；有了，跨过接缝的变化不超过原来声音里最大的两倍
  const src = Int16Array.from(x, q), local = maxStep(src);
  const hard = Math.abs(q(x[y0]) - q(x[x0 - 1]));
  assert.ok(hard > 2 * local, `这个例子硬接会咔嗒一下：${hard} vs ${local}`);
  const step = maxStep(out, x0 - H - 2, x0 + H + 2);
  assert.ok(step <= 2 * local, `${step} vs ${local}`);
});

test('拼声音：交叉淡化读到来源外面的算 0（不越界）；挨着静音的一边 10 毫秒淡入淡出；静音是 0', () => {
  const x = f32(tone(4000, 2)), y = f32(tone(3000, 7)), pcmOf = (s) => (s === X ? x : y);
  // 从 X 的结尾直接接到 Y 的开头（不相连：交叉淡化要读 X 结尾后面、Y 开头前面，都在来源外面）
  const out = renderItems([{ src: X, a: 0, b: 4000 }, { src: Y, a: 0, b: 3000 }], pcmOf, SR);
  assert.equal(out.length, 7000);
  assert.ok(out.every(Number.isFinite));
  const m = renderItems(join(whole(X, 4000), whole(Y, 3000), SR), pcmOf, SR), G = GAP_FADE_SEC * SR, gap = GAP_SEC * SR;
  assert.equal(m.length, 7000 + gap);
  for (let i = 4000; i < 4000 + gap; i++) if (m[i] !== 0) assert.fail('静音 ' + i);
  assert.ok(Math.abs(m[3999]) <= 8000 / G + 1, '静音前淡出');
  assert.ok(Math.abs(m[4000 + gap]) <= 8000 / G + 1, '静音后淡入');
  // 很短的一段（比交叉淡化短）：淡化缩到一半，不出错
  const tiny = renderItems([{ src: X, a: 0, b: 1000 }, { src: X, a: 2000, b: 2010 }, { src: X, a: 3000, b: 4000 }], pcmOf, SR);
  assert.equal(tiny.length, 2010);
});

test('波形：每 256 个样本的峰值；按分贝画（最响 = 1，往下 54 dB 到底）', () => {
  const pcm = new Int16Array(BIN * 3 + 10);
  pcm[5] = -16384; pcm[BIN + 7] = 32767; pcm[BIN * 3 + 2] = 328;
  const bins = binsOf(pcm);
  assert.equal(bins.length, 4);
  assert.deepEqual([...bins].map(v => Math.round(v * 1000) / 1000), [0.5, 1, 0, 0.01]);
  const top = peakDb(bins);
  assert.ok(Math.abs(top) < 0.01);
  assert.equal(dbHeight(bins[1], top), 1);
  assert.ok(Math.abs(dbHeight(bins[0], top) - (1 - 6.02 / 54)) < 0.01);
  assert.ok(Math.abs(dbHeight(bins[3], top) - (1 - 40 / 54)) < 0.01, '−40 dB 的小声话也看得见');
  assert.equal(dbHeight(0, top), 0);
});

test('采样率和内存：16 kHz 的（床头模式）按 16 kHz；24 / 48 kHz 按 24 kHz；编码器只有 16 kHz；手机上长的降到 16 kHz；太长 → long', () => {
  assert.equal(wantRate([16000, 16000]), 16000);
  assert.equal(wantRate([16000, 48000]), 24000);
  assert.equal(wantRate([24000]), 24000);
  assert.equal(wantRate([null]), 24000, '不知道的按 48 kHz');
  assert.equal(wantRate([]), 24000);
  assert.equal(wantRate([48000], 16000), 16000, '编码器只支持 16 kHz');
  assert.equal(wantRate([48000], null), 24000, '编不了（存 WAV）：照样按 24 kHz');
  // 每个样本 6 字节；立体声解码时多出（2 + 1）× 4 字节
  assert.equal(estBytes([{ sec: 10, ch: 1 }], 24000), 10 * 24000 * 6);
  assert.equal(estBytes([{ sec: 10, ch: 2 }, { sec: 5, ch: 1 }], 16000), 15 * 16000 * 6 + 10 * 16000 * 12);
  const mono = (min) => [{ sec: min * 60, ch: 1 }];
  assert.equal(pickWorkRate(mono(10), { want: 24000, mobile: true }), 24000);
  assert.equal(pickWorkRate(mono(20), { want: 24000, mobile: true }), 16000, 'iPhone 上 20 分钟：24 kHz 放不下、16 kHz 放得下');
  assert.equal(pickWorkRate(mono(25), { want: 24000, mobile: true }), 'long');
  assert.equal(pickWorkRate(mono(25), { want: 24000, mobile: false }), 24000, 'Mac 上 25 分钟照样剪');
  assert.equal(pickWorkRate(mono(31), { want: 16000, mobile: false }), 'long', '超过 30 分钟：哪儿都不剪');
  assert.equal(pickWorkRate([{ sec: 6 * 60, ch: 1 }], { want: 24000, mobile: true }), 24000);
  assert.equal(pickWorkRate([{ sec: 6 * 60, ch: 2 }], { want: 24000, mobile: true }), 16000, '立体声解码时的那一份也算');
  assert.equal(pickWorkRate([{ sec: 10 * 60, ch: 2 }], { want: 24000, mobile: true }), 'long');
  assert.equal(maxFitSec({ mobile: true }), Math.floor(LIMITS.mobileBytes / 96000));
  assert.ok(maxFitSec({ mobile: true }) / 60 > 23 && maxFitSec({ mobile: true }) / 60 < 24);
  assert.equal(maxFitSec({ mobile: false }), 30 * 60);
});

test('新录音的字段：只剪了一段 → 名字不变；分成两段 → 第二段「名字（2）」（重名往后挪）；合并的用第一段的名字；没名字的不起；时长、开始时刻、从哪来', () => {
  const origs = new Map([
    [X, { sha256: X, name: '下雨了', origName: '测试录音.m4a', startedAt: Date.UTC(2026, 10, 4, 18, 58), durationSec: 2 }],
    [Y, { sha256: Y, origName: '测试录音 2（3）.wav', durationSec: 1 }],
    [Z, { sha256: Z, origName: '', durationSec: 1 }],
  ]);
  const part = (b, n) => `${b}（${n}）`;
  // 裁剪：名字原样（origName 也照抄），开始时刻往后挪
  const [t] = outputFields([{ items: [{ src: X, a: 2400, b: 36000 }] }], { same: [false], origs, sr: SR, part });
  assert.deepEqual(t, { origName: '测试录音.m4a', durationSec: 1.4, editedFrom: [{ sha256: X, from: 0.1, to: 1.5 }], startedAt: origs.get(X).startedAt + 100, name: '下雨了' });
  // 分成两段：第二段「下雨了（2）」；「下雨了（2）」已经有了 → 「下雨了（3）」
  const [l, r] = splitAt(whole(X, 48000), 24000);
  const two = outputFields([{ items: l }, { items: r }], { same: [false, false], origs, sr: SR, part });
  assert.deepEqual(two.map(f => f.name), ['下雨了', '下雨了（2）']);
  assert.equal(two[1].startedAt, origs.get(X).startedAt + 1000);
  assert.deepEqual(outputFields([{ items: l }, { items: r }], { same: [false, false], origs, sr: SR, part, taken: ['下雨了（2）'] }).map(f => f.name), ['下雨了', '下雨了（3）']);
  // 只有原文件名：第一段不起名字（显示原文件名），第二段用原文件名去掉结尾的（n）
  const [yl, yr] = splitAt(whole(Y, 24000), 12000);
  const ys = outputFields([{ items: yl }, { items: yr }], { same: [false, false], origs, sr: SR, part });
  assert.deepEqual(ys.map(f => [f.name, f.origName]), [[undefined, '测试录音 2（3）.wav'], ['测试录音 2（2）', '测试录音 2（3）.wav']]);
  assert.equal(partBase('测试录音 (4)'), '测试录音');
  // 没名字、没原文件名：都不起名字
  const [zl, zr] = splitAt(whole(Z, 24000), 12000);
  assert.deepEqual(outputFields([{ items: zl }, { items: zr }], { same: [false, false], origs, sr: SR, part }).map(f => f.name), [undefined, undefined]);
  // 合并：第一段的名字、origName 空着；从哪来：两个范围（静音不算）
  const [m] = outputFields([{ items: join(whole(X, 48000), whole(Y, 24000), SR) }], { same: [false], origs, sr: SR, part });
  assert.deepEqual([m.name, m.origName, m.durationSec, m.editedFrom.length], ['下雨了', '', 3.5, 2]);
  // 没改的 → null
  assert.deepEqual(outputFields([{ items: whole(X, 48000) }], { same: [true], origs, sr: SR, part }), [null]);
});

test('新录音的字段：床头模式起的名字（开始的时刻 HH:MM）按各自的开始时刻重新起（那一晚的时区）', () => {
  const tz = 'Asia/Shanghai', start = Date.UTC(2026, 10, 4, 18, 58, 50);      // 上海 02:58:50
  const night = { sha256: X, name: '02:58', origName: '', startedAt: start, durationSec: 30 };
  assert.equal(nightNamed(night, tz), true);
  assert.equal(nightNamed({ ...night, name: '梦话' }, tz), false);
  const origs = new Map([[X, night]]), sr = 16000;
  const [l, r] = splitAt(whole(X, 30 * sr), 20 * sr);          // 第二段从 02:59:10 开始
  const fs = outputFields([{ items: l }, { items: r }], { same: [false, false], origs, sr, tz });
  assert.deepEqual(fs.map(f => f.name), ['02:58', '02:59']);
  // 两段都在同一分钟里：后一段加（2）
  const [a, b] = splitAt(whole(X, 30 * sr), 5 * sr);
  assert.deepEqual(outputFields([{ items: a }, { items: b }], { same: [false, false], origs, sr, tz }).map(f => f.name), ['02:58', '02:58（2）']);
});

test('草稿里转出的字：裁剪换成新录音；分成两段给第一段；合并的接成一段；没改过的草稿重新拼，改过的一个字不动', () => {
  const N1 = '1'.repeat(64), N2 = '2'.repeat(64);
  const draft = { text: '第一段的话\n\n第二段的话', source: 'whisper-base@Mac', parts: [{ sha256: X, text: '第一段的话' }, { sha256: Y, text: '第二段的话' }] };
  // 裁剪 X
  const t = remapParts(draft, { outs: [{ changed: true, sha: N1, uses: [X] }, { changed: false, sha: Y, uses: [Y] }], order: [N1, Y] });
  assert.deepEqual(t.parts.map(p => [p.sha256, p.text]), [[N1, '第一段的话'], [Y, '第二段的话']]);
  assert.equal(t.text, draft.text);
  // 分成两段：字给第一段
  const s = remapParts(draft, { outs: [{ changed: true, sha: N1, uses: [X] }, { changed: true, sha: N2, uses: [X] }, { changed: false, sha: Y, uses: [Y] }], order: [N1, N2, Y] });
  assert.deepEqual(s.parts.map(p => p.sha256), [N1, Y]);
  // 合并：接成一段（空一行），拼出来的字一样
  const m = remapParts(draft, { outs: [{ changed: true, sha: N1, uses: [X, Y] }], order: [N1] });
  assert.deepEqual(m.parts, [{ sha256: N1, text: '第一段的话\n\n第二段的话' }]);
  assert.equal(m.text, draft.text);
  // 草稿改过：字不动，只换记录
  const touched = { ...draft, text: '改过的草稿' };
  assert.equal(remapParts(touched, { outs: [{ changed: true, sha: N1, uses: [X, Y] }], order: [N1] }).text, '改过的草稿');
  // 没有 parts（粘贴的草稿）、没有草稿：原样
  assert.deepEqual(remapParts({ text: '粘贴的', source: 'paste' }, { outs: [], order: [] }), { text: '粘贴的', source: 'paste' });
  assert.equal(remapParts(null, { outs: [], order: [] }), null);
});
