// 剪辑录音的波形（views/clipedit.js 用）：<canvas> 画峰值（按分贝，core/clipEdit.js 的 dbHeight）、选中的那段（主色淡底）、播放头（主色的竖线），
// 两个把手（选中的开头、结尾）：一根 3px 的竖条 + 挂在波形下面的圆钮（手指不挡住声音），点按区 44px 宽、连圆钮一样高。
// 左右各留 24px：开头的把手不在 iPhone 左边缘的返回手势区里（ui/swipe.js 也不管最左边的 20px）。
// 手势（Pointer Events，按下就 setPointerCapture）：拖把手 → onHandle(哪个, 样本, 'start'|'move'|'end'|'tap')（夹在哪里、不交叉由页面管，再 update 回来；
//   'tap'：只是点了一下，放回按下时的位置）。
//   按下去把手不动（'start' 给的是它现在的位置），拖的时候跟着手指挪了多少就挪多少（手指按在竖条旁边几像素也不会先跳过去）；
//   两个把手离得近、点按区叠在一起时，按在两根竖条中点左边的是开头、右边的是结尾。
//   在波形上点一下（挪动不到 8px）→ onSeek(样本)：点在把手的点按区里、但不在竖条和圆钮上的也算（选中的不变）；
//   放大的时候在波形上拖 → onPan(往哪边挪了多少个样本)。只有波形 touch-action: none，页面别的地方照样能滚。
// 把手是 role="slider"：Tab 能到，← → ↑ ↓ 各 0.1 秒（按住 Shift、Page Up / Page Down 1 秒），Home / End 到头 → onNudge(哪个, 秒)，读屏念「选中的开头 0:03.2」。
// 波形本身也是 role="slider"（播放头）：Tab 能到，同样的键 → onHeadNudge(秒)，读屏念播放头的时间。
// 画不了（Node 的假 DOM 没有 getContext）就只摆把手，不出错。颜色从 CSS 变量取（深色模式自己对）。
import { h } from './dom.js';
import { dbHeight } from '../core/clipEdit.js';

export const WAVE_H = 132, KNOB_H = 34, PAD = 24, TAP_PX = 8;
const BAR = 2, STEP = 3, HIT = 22, GRIP_PX = 7;          // HIT：点按区一半宽；GRIP_PX：离竖条这么近算按在竖条上
/** 把手的键 → 挪几秒（不认识的 → null） */
const KEY_SEC = { ArrowLeft: -0.1, ArrowDown: -0.1, ArrowRight: 0.1, ArrowUp: 0.1, PageDown: -1, PageUp: 1, Home: -Infinity, End: Infinity };

/**
 * @param {{ labels: { wave: string, a: string, b: string }, fmt: (sec: number) => string, onSeek?: Function, onHandle?: Function, onNudge?: Function, onPan?: Function, onHeadNudge?: Function }} o
 * @returns {{ el: HTMLElement, update(view): void, drawNow(): void, handleEl(which): HTMLElement, destroy(): void }}
 *   view = { bins, bin, len, sr, sel: { a, b }, head, active: 'a' | 'b', win: { a, b }（看得见的那一段，样本）, dbMax, zoomed }
 */
export function waveView({ labels, fmt, onSeek = () => {}, onHandle = () => {}, onNudge = () => {}, onPan = () => {}, onHeadNudge = () => {} }) {
  let view = null, raf = 0, gone = false;
  const canvas = h('canvas.ce-canvas', { 'aria-hidden': 'true' });
  const area = h('div.ce-wave-area', { role: 'slider', tabindex: 0, 'aria-label': labels.wave, 'aria-orientation': 'horizontal',
    onkeydown: (e) => {
      const sec = KEY_SEC[e.key];
      if (sec == null) return;
      e.preventDefault();
      onHeadNudge(Number.isFinite(sec) && e.shiftKey ? Math.sign(sec) : sec);
    } });
  const handle = (which) => {
    const el = h('div.ce-handle', { role: 'slider', tabindex: 0, 'aria-label': which === 'a' ? labels.a : labels.b, 'aria-orientation': 'horizontal', dataset: { which },
      onkeydown: (e) => {
        const sec = KEY_SEC[e.key];
        if (sec == null) return;
        e.preventDefault();
        onNudge(which, Number.isFinite(sec) && e.shiftKey ? Math.sign(sec) : sec);
      } },
    h('span.ce-handle-bar'), h('span.ce-handle-knob'));
    grab(el);
    return el;
  };
  const ha = handle('a'), hb = handle('b');
  const el = h('div.ce-wave', null, area, canvas, ha, hb);

  const box = () => (el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 0, width: 0 });
  const width = () => box().width || el.clientWidth || 0;
  /** 屏幕上的 x（clientX）→ 样本 */
  function sampleAt(clientX) {
    if (!view) return 0;
    const r = box(), w = Math.max(1, (r.width || 1) - 2 * PAD), f = Math.max(0, Math.min(1, (clientX - (r.left || 0) - PAD) / w));
    return Math.round(view.win.a + f * (view.win.b - view.win.a));
  }
  /** 样本 → 容器里的 x（px） */
  function xOf(sample, w = width()) {
    if (!view || view.win.b <= view.win.a) return PAD;
    return PAD + ((sample - view.win.a) / (view.win.b - view.win.a)) * Math.max(1, w - 2 * PAD);
  }

  // ---------- 手势 ----------
  const shown = (sample) => !!view && sample >= view.win.a && sample <= view.win.b;
  /** 按在 x（容器里的 px）上抓的是哪个把手：两个的点按区都盖住它 → 看在两根竖条中点的哪一边；只有一个 → 那个 */
  function pickHandle(x, fallback) {
    const xa = xOf(view.sel.a), xb = xOf(view.sel.b);
    const inA = shown(view.sel.a) && Math.abs(x - xa) <= HIT, inB = shown(view.sel.b) && Math.abs(x - xb) <= HIT;
    if (inA && inB) return x < (xa + xb) / 2 || (x === (xa + xb) / 2 && fallback === 'a') ? 'a' : 'b';
    return inA ? 'a' : inB ? 'b' : fallback;
  }
  function grab(node) {
    node.addEventListener('pointerdown', (e) => {
      if (!view || (e.button != null && e.button !== 0)) return;
      e.preventDefault(); e.stopPropagation();
      try { node.setPointerCapture(e.pointerId); } catch (x) { /* 假的 DOM */ }
      const r = box(), x0 = e.clientX, x = x0 - (r.left || 0), y = Number(e.clientY) - (r.top || 0);
      const which = pickHandle(x, node.dataset.which), el = which === 'a' ? ha : hb;
      el.focus && el.focus({ preventScroll: true });
      const from = which === 'a' ? view.sel.a : view.sel.b, off = x - xOf(from);
      const onGrip = Math.abs(off) <= GRIP_PX || y >= WAVE_H;       // 按在竖条上、圆钮那一排：一定是抓把手
      let last = from, far = 0;
      onHandle(which, from, 'start');
      const move = (ev) => {
        far = Math.max(far, Math.abs(ev.clientX - x0));
        last = sampleAt(ev.clientX - off);                         // 手指和竖条的距离不变
        onHandle(which, last, 'move');
      };
      const done = () => { node.removeEventListener('pointermove', move); node.removeEventListener('pointerup', up); node.removeEventListener('pointercancel', cancel); };
      const up = () => {
        done();
        if (!onGrip && far <= TAP_PX) { onHandle(which, from, 'tap'); onSeek(sampleAt(x0)); return; }   // 只是在把手旁边的波形上点了一下：放播放头
        onHandle(which, last, 'end');
      };
      const cancel = () => { done(); onHandle(which, last, 'end'); };
      node.addEventListener('pointermove', move); node.addEventListener('pointerup', up); node.addEventListener('pointercancel', cancel);
    });
  }
  area.addEventListener('pointerdown', (e) => {
    if (!view || (e.button != null && e.button !== 0)) return;
    try { area.setPointerCapture(e.pointerId); } catch (x) { /* 假的 DOM */ }
    const x0 = e.clientX, w0 = view.win;
    let moved = false;
    const move = (ev) => {
      if (Math.abs(ev.clientX - x0) > TAP_PX) moved = true;
      if (moved && view.zoomed) {
        const per = (w0.b - w0.a) / Math.max(1, width() - 2 * PAD);
        onPan(Math.round(-(ev.clientX - x0) * per), w0);
      }
    };
    const up = (ev) => {
      area.removeEventListener('pointermove', move); area.removeEventListener('pointerup', up); area.removeEventListener('pointercancel', cancel);
      if (!moved) onSeek(sampleAt(ev.clientX));
    };
    const cancel = () => { area.removeEventListener('pointermove', move); area.removeEventListener('pointerup', up); area.removeEventListener('pointercancel', cancel); };
    area.addEventListener('pointermove', move); area.addEventListener('pointerup', up); area.addEventListener('pointercancel', cancel);
  });

  // ---------- 画 ----------
  function place(node, sample, active) {
    const w = width(), x = xOf(sample, w), inside = !view || shown(sample);
    node.style.left = Math.round(x - HIT) + 'px';
    node.style.visibility = inside ? '' : 'hidden';
    node.classList.toggle('on', !!active);
    const sec = view ? sample / view.sr : 0;
    node.setAttribute('aria-valuemin', '0');
    node.setAttribute('aria-valuemax', String(view ? Math.round(view.len / view.sr * 10) / 10 : 0));
    node.setAttribute('aria-valuenow', String(Math.round(sec * 10) / 10));
    node.setAttribute('aria-valuetext', fmt(sec));
  }
  /** 把手跟着手指马上挪（波形下一帧再画）；波形（播放头的 slider）的读屏文字 */
  function placeAll() {
    if (gone || !view) return;
    place(ha, view.sel.a, view.active === 'a');
    place(hb, view.sel.b, view.active === 'b');
    const sec = view.head / view.sr;
    area.setAttribute('aria-valuemin', '0');
    area.setAttribute('aria-valuemax', String(Math.round(view.len / view.sr * 10) / 10));
    area.setAttribute('aria-valuenow', String(Math.round(sec * 10) / 10));
    area.setAttribute('aria-valuetext', fmt(sec));
  }
  function draw() {
    raf = 0;
    if (gone || !view) return;
    placeAll();
    const g = canvas.getContext ? canvas.getContext('2d') : null;
    const w = width();
    if (!g || !w) return;
    const dpr = (globalThis.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(WAVE_H * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(WAVE_H * dpr);
      canvas.style.width = w + 'px'; canvas.style.height = WAVE_H + 'px';
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, WAVE_H);
    const css = getComputedStyle(el), v = (k, d) => (css.getPropertyValue(k) || '').trim() || d;
    const accent = v('--accent', '#b04462'), muted = v('--muted', '#7a6c65'), line = v('--accent-text', '#b04462');
    const { win, bins, bin, sel } = view, span = Math.max(1, win.b - win.a), inner = Math.max(1, w - 2 * PAD);
    // 选中的那段：主色淡底
    const sx = Math.max(PAD, xOf(sel.a, w)), ex = Math.min(w - PAD, xOf(sel.b, w));
    if (ex > sx) { g.globalAlpha = 0.18; g.fillStyle = accent; g.fillRect(sx, 0, ex - sx, WAVE_H); g.globalAlpha = 1; }
    // 峰值：每 3px 一根 2px 的条，把这一格里的 bin 取最大
    const mid = WAVE_H / 2, half = mid - 6;
    for (let x = PAD; x < w - PAD; x += STEP) {
      const s0 = win.a + ((x - PAD) / inner) * span, s1 = win.a + ((x + STEP - PAD) / inner) * span;
      let peak = 0;
      for (let k = Math.max(0, Math.floor(s0 / bin)), e = Math.min(bins.length - 1, Math.floor(s1 / bin)); k <= e; k++) if (bins[k] > peak) peak = bins[k];
      const hh = Math.max(1, dbHeight(peak, view.dbMax) * half);
      const s = (s0 + s1) / 2, inSel = s >= sel.a && s < sel.b;
      g.globalAlpha = inSel ? 1 : 0.35;
      g.fillStyle = inSel ? accent : muted;
      g.fillRect(x, mid - hh, BAR, hh * 2);
    }
    g.globalAlpha = 1;
    // 播放头
    if (view.head >= win.a && view.head <= win.b) { g.fillStyle = line; g.fillRect(Math.round(xOf(view.head, w)) - 1, 0, 2, WAVE_H); }
  }
  const soon = () => { if (raf || gone) return; raf = (globalThis.requestAnimationFrame || ((f) => setTimeout(f, 16)))(draw); };
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(soon) : null;
  if (ro) ro.observe(el);

  return {
    el,
    update(next) { view = next; placeAll(); soon(); },
    /** 马上画（测试、截图用；一般 update 就够了） */
    drawNow() { draw(); },
    /** 把手的元素（页面把焦点放回来用） */
    handleEl: (which) => (which === 'a' ? ha : hb),
    destroy() { gone = true; if (ro) ro.disconnect(); },
  };
}
