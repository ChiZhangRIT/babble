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
