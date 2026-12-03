// 面板（ui/dom.js 的 sheet）在手机上跟着「看得见的区域」（visualViewport）：键盘弹出来时贴着键盘上边、收起来回到底边，
// 关了以后不再跟着。最小 DOM + 假的 visualViewport、dialog；不碰浏览器。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Element, installDom } from './helpers/dom.mjs';
import { sheet } from '../src/ui/dom.js';

function fakeViewport(height) {
  const on = {};
  const vv = { offsetTop: 0, height, on,
    addEventListener: (k, f) => { (on[k] ||= new Set()).add(f); }, removeEventListener: (k, f) => { on[k]?.delete(f); },
    emit: (k) => { for (const f of on[k] || []) f(); } };
  return vv;
}

test('面板跟着看得见的区域：键盘弹出来贴着键盘上边、被往下推了也跟着，收起来回到底边；关了以后不再跟着', () => {
  const dom = installDom();
  const proto = Element.prototype;
  const had = { showModal: proto.showModal, close: proto.close };
  proto.showModal = function () { this.open = true; };
  proto.close = function () { this.open = false; this.fire('close'); };
  try {
    const vv = fakeViewport(800);
    Object.assign(globalThis.window, { innerHeight: 800, visualViewport: vv });
    const mk = dom.doc.createElement;                     // 最小 DOM 的 style 是普通对象：补上 setProperty
    dom.doc.createElement = (tag) => { const el = mk(tag); el.style.setProperty = function (k, v) { this[k] = v; }; return el; };
    const s = sheet(new Element('div'), { title: '改名' });
    const st = s.el.style;
    vv.emit('resize');
    assert.deepEqual([st['--sheet-kb'], st['--sheet-vh']], ['0px', '800px'], '没有键盘：贴着底边');
    vv.height = 460; vv.emit('resize');                   // 键盘 340 高
    assert.deepEqual([st['--sheet-kb'], st['--sheet-vh']], ['340px', '460px'], '键盘上边');
    vv.offsetTop = 120; vv.emit('scroll');               // iOS 把看得见的区域往下推了
    assert.equal(st['--sheet-kb'], '220px', '看得见的底边是 120 + 460 = 580：离整页底边 220');
    vv.offsetTop = 0; vv.height = 800; vv.emit('resize'); // 键盘收起来
    assert.equal(st['--sheet-kb'], '0px');
    s.close();
    assert.equal((vv.on.resize || new Set()).size + (vv.on.scroll || new Set()).size, 0, '关了：不再跟着');
  } finally {
    proto.showModal = had.showModal; proto.close = had.close;
    dom.restore();
  }
});

test('没有 visualViewport（老浏览器、桌面）：面板照常开关，不出错', () => {
  const dom = installDom();
  const proto = Element.prototype;
  const had = { showModal: proto.showModal, close: proto.close };
  proto.showModal = function () { this.open = true; };
  proto.close = function () { this.open = false; this.fire('close'); };
  try {
    const s = sheet(new Element('div'), { title: 'x' });
    assert.equal(s.el.open, true);
    s.close();
    assert.equal(s.el.open, false);
  } finally {
    proto.showModal = had.showModal; proto.close = had.close;
    dom.restore();
  }
});

/** 打开一个面板（最小 DOM 补上 showModal / close / getBoundingClientRect）→ { s, send(type, x, y, target), dom, done } */
function openAt(rect, opts = {}) {
  const dom = installDom();
  const proto = Element.prototype;
  const had = { showModal: proto.showModal, close: proto.close };
  proto.showModal = function () { this.open = true; };
  proto.close = function () { this.open = false; this.fire('close'); };
  const s = sheet(new Element('div'), { title: '改名', ...opts });
  s.el.getBoundingClientRect = () => rect;
  const send = (type, x, y, target = s.el) => {
    const ev = { type, target, clientX: x, clientY: y, stopped: false, prevented: false, stopPropagation() { this.stopped = true; }, preventDefault() { this.prevented = true; } };
    for (const fn of [...(s.el.events[type] || [])]) fn(ev);
    return ev;
  };
  return { s, send, dom, done() { proto.showModal = had.showModal; proto.close = had.close; dom.restore(); } };
}
const SHEET = { left: 0, right: 390, top: 500, bottom: 844 };       // 手机上贴着底边的面板

test('点遮罩：按下、抬起都在面板外面 → 关上；紧跟着补发的那一下 click 吞掉，不会点到后面的按钮', () => {
  const o = openAt(SHEET);
  try {
    o.send('pointerdown', 200, 200);
    o.send('pointerup', 200, 200);
    assert.equal(o.s.el.open, false, '抬起就关');
    const stops = [...(globalThis.window.events.click || [])];
    assert.equal(stops.length, 1, '等着吞掉下一个 click');
    const ev = { stopPropagation() { this.stopped = true; }, preventDefault() { this.prevented = true; } };
    stops[0](ev);
    assert.ok(ev.stopped && ev.prevented, '那一下 click 不往下传');
    assert.equal((globalThis.window.events.click || new Set()).size, 0, '只吞一次');
  } finally { o.done(); }
});

test('面板被挤到屏幕外面（iOS 键盘那一类）：看得见的地方点哪里都关得掉', () => {
  const o = openAt({ left: 0, right: 390, top: 900, bottom: 1240 });   // 整个在屏幕（844 高）下面
  try {
    o.send('pointerdown', 195, 700);
    o.send('pointerup', 195, 700);
    assert.equal(o.s.el.open, false);
  } finally { o.done(); }
});

test('在面板里按下（输入框里拖选文字）、松手落到外面：不关；在面板里点：不关', () => {
  const o = openAt(SHEET);
  try {
    const input = new Element('input');
    o.send('pointerdown', 100, 600, input);
    o.send('pointerup', 100, 300);
    o.send('click', 100, 300);
    assert.equal(o.s.el.open, true, '拖出去不算');
    o.send('pointerdown', 100, 600);                      // 面板自己的空白处（target 是面板，但在面板里面）
    o.send('pointerup', 100, 600);
    o.send('click', 100, 600);
    assert.equal(o.s.el.open, true, '点在面板里不算');
  } finally { o.done(); }
});

test('有没保存的修改（beforeClose 不让关）：点遮罩只问一次，不会抬起问一次、click 再问一次', () => {
  let asked = 0;
  const o = openAt(SHEET, { beforeClose: () => { asked++; return false; } });
  try {
    o.send('pointerdown', 200, 200);
    o.send('pointerup', 200, 200);
    o.send('click', 200, 200);
    assert.equal(asked, 1);
    assert.equal(o.s.el.open, true);
    assert.equal((globalThis.window.events.click || new Set()).size, 0, '没关上：不吞 click');
  } finally { o.done(); }
});

test('没有 pointer 事件的老路子：只有 click（按下也在外面）照样关', () => {
  const o = openAt(SHEET);
  try {
    o.send('pointerdown', 200, 200);
    o.send('click', 200, 200);
    assert.equal(o.s.el.open, false);
  } finally { o.done(); }
});
