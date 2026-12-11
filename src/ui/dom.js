// 界面小工具：建元素（文字一律用 textContent，不拼 HTML）、顶层页面吸顶的顶栏（键盘给的焦点被吸顶的栏挡住时滚出来）、图标、提示条、面板、确认框、复制、下载、长按。
import { t } from '../i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * h('div.card#main', { onclick, title }, '文字', 子元素, [数组也行], null 跳过)
 * 标签名后可跟 .class 和 #id；attrs 里 on* 是事件，class / style（对象）/ dataset 特殊处理，
 * value / checked / selected / disabled / hidden 设成属性值，其余写成 HTML 属性（true → 空字符串，false/null 跳过）。
 * svg：标签名是 svg 或 attrs.svg 为 true 时用 SVG 命名空间（svg 的子元素也要带 svg: true）。
 */
export function h(tag, attrs, ...kids) {
  if (attrs == null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) { kids.unshift(attrs); attrs = {}; }
  const m = /^([a-zA-Z][\w-]*)?(.*)$/.exec(tag);
  const name = m[1] || 'div';
  const el = name === 'svg' || attrs.svg ? document.createElementNS(SVG_NS, name) : document.createElement(name);
  const cls = [];
  for (const [, kind, val] of m[2].matchAll(/([.#])([^.#]+)/g)) { if (kind === '.') cls.push(val); else el.id = val; }
  if (cls.length) el.setAttribute('class', cls.join(' '));
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false || k === 'svg') continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.setAttribute('class', ((el.getAttribute('class') || '') + ' ' + v).trim());
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'disabled' || k === 'hidden') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, kids);
  return el;
}
function append(el, kids) {
  for (const k of kids) {
    if (k == null || k === false) continue;
    if (Array.isArray(k)) append(el, k);
    else el.appendChild(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------- 顶层页面的顶栏 ----------
/**
 * 顶层页面（呓语的列表 / 日历、设置；app.js 里双栏右栏空着时、安全模式；恢复数据那一屏 ui/recovery.js）最上面那一行：topBar(按钮…) → div.top-bar > div.toolbar。
 * 一定放在页面容器（.pane）的第一个、大标题（header.page-head）前面，不放进 .page-head：滚过大标题它就不吸了。
 * iOS 26 装到主屏幕的 App：最上面没有一条贴着顶边、吸顶 / 固定、底色不透明的栏时，系统在状态栏下面画一层渐变模糊，
 * 把第一行的按钮、大标题糊掉（房屋账本的 .topbar 一直吸顶，没有这个问题；四个 App 一样，styles.css 的 .top-bar）。
 * 没有按钮的页面也要有（空的 44px），大标题还在原来的位置
 */
export const topBar = (...actions) => h('div.top-bar', null, h('div.toolbar', null, ...actions));
/**
 * 录音页（近黑）那几屏最上面的吸顶栏：和 topBar 一样（.top-bar > .toolbar），加 .n-tbar（底色 --n-bg、按 .night 的宽度和边距排，见 styles.css）。
 * views/record.js（「只录音」开始、录着、保存好了、出错）、views/bedside.js（准备、收尾、结束、开不了）放在页面容器的第一个；
 * 「边录边写」那一屏、整夜那一屏自己就盖住整个屏幕，那时藏起来（hidden）
 */
export const nightBar = () => h('div.top-bar.n-tbar', null, h('div.toolbar'));
/** 吸顶的顶栏（.top-bar / .navbar）下沿在屏幕上的位置：被它挡住的不算看得见，判断要不要滚过去从这里量（不在页面容器里的 → 0） */
export function barBottom(el) {
  const pane = el.closest('.pane');
  const bar = pane && (pane.querySelector('.top-bar') || pane.querySelector('.navbar'));
  return bar ? bar.getBoundingClientRect().bottom : 0;
}
/**
 * 用键盘（Tab）把焦点给了被吸顶的栏挡住的东西：往回滚，露到栏下面再留 8px（只在 Tab 挪的焦点上调，见下面的 revealOnTab；照 PickNest）。WebKit 给焦点时只看它在不在
 * 滚动区域里，不管上面盖着的吸顶栏，CSS 的 scroll-padding 这时也不看（只有 scrollIntoView 看），所以只能自己滚。
 * 挡着它的是这一栏（pane）里排在它前面、position: sticky 的子元素：顶层页面的 .top-bar，推入的页面的 .navbar。
 * 手指、鼠标点的不管（点得到就没被挡着；认不出 :focus-visible 的旧浏览器照样管）；焦点就在吸顶的栏里的不管。
 * @param {Element} el 刚拿到焦点的 @param {Element} pane 它所在的那一栏 @param {Element} scroller 滚的那个（手机上是整页）
 */
export function revealFocused(el, pane, scroller) {
  if (!el || !pane || !scroller || el === pane) return;
  try { if (!el.matches(':focus-visible')) return; } catch (e) { /* 认不出 :focus-visible：照样管 */ }
  let cover = 0;
  for (const c of pane.children) {
    const sticky = getComputedStyle(c).position === 'sticky';
    if (c.contains(el)) { if (sticky) return; break; }
    if (sticky) cover = Math.max(cover, c.getBoundingClientRect().bottom);
  }
  const over = cover - el.getBoundingClientRect().top;
  if (over > 0) scroller.scrollTop = Math.max(0, scroller.scrollTop - over - 8);
}

/** 按了 Tab 以后多久以内拿到的焦点算 Tab 挪过去的：挪焦点是 keydown 的默认动作，同一下里就到 focusin，留一点余地 */
const TAB_MOVE_MS = 300;
/**
 * 只有键盘 Tab / Shift+Tab 挪过去的焦点才 revealFocused（app.js 装一次；照 PickNest）。程序给的焦点不管：用过键盘以后，重画完放回焦点的
 * focus({ preventScroll: true })（app.js 的 rerender、日历放回选中的那天、编辑页、左右滑关上以后）也算 :focus-visible，那时那一行可能早被用户滚出去了，
 * 同步拉下来、撤销一重画页面就会跳回去。手指点进输入框也不算（编辑页的原话很长，点在露出来的那部分不能跳走）。
 * keydown 用捕获，在页面自己的按键处理之前记下；focusin 在浏览器自己把焦点滚进来之前到，这里滚好了浏览器就不再滚。时间用 performance.now()（不会因为改了系统时间倒退）
 * @param {Document} doc
 * @param {(el: any) => Element|null} paneOf 焦点在哪一栏（面板里的、不在页面里的给 null）
 * @param {(pane: Element) => Element|null} scrollerOf 那一栏滚的是哪个（手机上是整页）
 * @param {() => number} [now] 测试给假的钟
 */
export function revealOnTab(doc, paneOf, scrollerOf, now = () => performance.now()) {
  let tabAt = -Infinity;
  doc.addEventListener('keydown', e => { if (e.key === 'Tab') tabAt = now(); }, true);
  doc.addEventListener('focusin', e => {
    if (now() - tabAt > TAB_MOVE_MS) return;
    const pane = paneOf(e.target);
    if (pane) revealFocused(e.target, pane, scrollerOf(pane));
  });
}

// ---------- 图标（和设计稿同一套，24×24 线条图标；play/pause 是实心；snout 是彩色猪鼻子） ----------
const P = d => ['path', { d }];
const C = (cx, cy, r) => ['circle', { cx, cy, r }];
const ICONS = {
  play: { fill: true, kids: [P('M7 4.8c0-1 1.1-1.6 1.9-1.1l11.2 7.2c.8.5.8 1.7 0 2.2L8.9 20.3c-.8.5-1.9-.1-1.9-1.1z')] },
  pause: { fill: true, kids: [['rect', { x: 6, y: 4.5, width: 4, height: 15, rx: 1.2 }], ['rect', { x: 14, y: 4.5, width: 4, height: 15, rx: 1.2 }]] },
  star: { kids: [P('M12 3.2l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.6l-5.2 2.8 1-5.9L3.5 9.4l5.9-.8z')] },
  search: { kids: [C(10.5, 10.5, 6.5), P('M15.5 15.5L20 20')] },
  chev: { kids: [P('M9 5.5l6.5 6.5L9 18.5')] },
  chevDown: { kids: [P('M6 9.5l6 6 6-6')] },
  back: { kids: [P('M15 4.5L7.5 12l7.5 7.5')] },
  share: { kids: [P('M12 3.5v11M8 7.5l4-4 4 4M7 10.5H6a1.5 1.5 0 00-1.5 1.5v7A1.5 1.5 0 006 20.5h12a1.5 1.5 0 001.5-1.5v-7a1.5 1.5 0 00-1.5-1.5h-1')] },
  more: { kids: [C(5.5, 12, 1.2), C(12, 12, 1.2), C(18.5, 12, 1.2)] },
  import: { kids: [P('M12 3.5v10M8 9.5l4 4 4-4M4 14v3.5A2.5 2.5 0 006.5 20h11a2.5 2.5 0 002.5-2.5V14')] },
  bubble: { kids: [P('M5.5 4.5h13a2 2 0 012 2v8.5a2 2 0 01-2 2H11l-4.5 3.5v-3.5h-1a2 2 0 01-2-2V6.5a2 2 0 012-2z'), P('M8 9h8M8 12.5h5')] },
  gear: { kids: [C(12, 12, 3), P('M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06A1.65 1.65 0 004.6 15a1.65 1.65 0 00-1.51-1H3a2 2 0 110-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06A1.65 1.65 0 009 4.6a1.65 1.65 0 001-1.51V3a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z')] },
  clock: { kids: [C(12, 12, 8.5), P('M12 7.5V12l3 2')] },
  moon: { kids: [P('M19.5 14.6A7.8 7.8 0 019.4 4.5a7.8 7.8 0 1010.1 10.1z')] },
  history: { kids: [P('M4.2 12a7.8 7.8 0 1 0 2.3-5.5L4.2 8.8'), P('M4.2 4.6v4.2h4.2'), P('M12 8v4.3l2.8 1.7')] },
  pencil: { kids: [P('M4.5 19.5l1-4.2L15.8 5a2 2 0 012.9 0l.3.3a2 2 0 010 2.9L8.7 18.5z')] },
  x: { kids: [P('M6.5 6.5l11 11M17.5 6.5l-11 11')] },
  check: { kids: [P('M5 12.5l4.5 4.5L19 7.5')] },
  plus: { kids: [P('M12 5v14M5 12h14')] },
  mic: { kids: [P('M12 3.5a3 3 0 00-3 3v5a3 3 0 006 0v-5a3 3 0 00-3-3z'), P('M6 11a6 6 0 0012 0M12 17v3.5')] },
  trash: { kids: [P('M4.5 7h15M9.5 7V5a1.5 1.5 0 011.5-1.5h2A1.5 1.5 0 0114.5 5v2M6.5 7l1 12a1.5 1.5 0 001.5 1.4h6a1.5 1.5 0 001.5-1.4l1-12')] },
  // 剪辑录音（views/clipedit.js）、移到另一条（views/entry.js 的 ⋯）
  scissors: { kids: [C(6.5, 6.5, 2.6), C(6.5, 17.5, 2.6), P('M8.6 8.1L19.5 18.5M8.6 15.9L19.5 5.5')] },
  undo: { kids: [P('M9 6.5L4.5 11 9 15.5'), P('M4.8 11h9.7a5 5 0 010 10H12')] },
  moveTo: { kids: [P('M4 13.5v4A2.5 2.5 0 006.5 20h11a2.5 2.5 0 002.5-2.5v-4'), P('M4 13.5h4.2l1.3 2.5h5l1.3-2.5H20'), P('M12 3.5v7.5M8.8 7.8L12 11l3.2-3.2')] },
  zoom: { kids: [C(10.5, 10.5, 6.5), P('M15.5 15.5L20 20M10.5 7.8v5.4M7.8 10.5h5.4')] },
  split: { kids: [P('M12 3.5v17'), P('M4.5 8.5v7M8 6.5v11M16 9v6M19.5 7v10')] },
  join: { kids: [P('M4.5 8.5v7M8 6.5v11M11.2 9.5v5M14.5 7.5v9M17.8 9v6')] },
  snout: { box: '0 0 32 24', color: true, kids: [
    ['ellipse', { cx: 16, cy: 12, rx: 15, ry: 11, fill: '#e98aa3' }], ['ellipse', { cx: 16, cy: 10.6, rx: 13.4, ry: 8.8, fill: '#ee96ad', opacity: '.55' }],
    ['ellipse', { cx: 11.4, cy: 12, rx: 2.6, ry: 4.1, fill: '#a9405a' }], ['ellipse', { cx: 20.6, cy: 12, rx: 2.6, ry: 4.1, fill: '#a9405a' }]] },
};
export const ICON_NAMES = Object.keys(ICONS);

/**
 * icon('play') → <svg class="ic ic-play">。label 给了就是有名字的图片（读屏会念），否则 aria-hidden。
 * 线条图标用 currentColor 描边，实心图标用 currentColor 填充；大小由 CSS（.ic 默认 22px）或 size 决定。
 */
export function icon(name, { cls = '', label = null, size = null } = {}) {
  const def = ICONS[name] || ICONS.more;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', def.box || '0 0 24 24');
  svg.setAttribute('class', ['ic', 'ic-' + name, def.fill ? 'ic-fill' : '', def.color ? 'ic-color' : '', cls].filter(Boolean).join(' '));
  if (size) { svg.setAttribute('width', size); svg.setAttribute('height', size); }
  if (label) { svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label); } else svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const [tag, attrs] of def.kids) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.appendChild(el);
  }
  return svg;
}

// ---------- 提示条 ----------
let toastTimer = null, toastGen = 0;
/**
 * toast('已删除', { ms: 10000, action: { label: '撤销', run: fn } })
 * 兼容旧写法 { action: '撤销', onAction: fn }。返回 { close }：只关自己这条——之后又弹了别的（只有一个 #toast），close 什么都不做
 * 提示条不挡按钮：显示期间跟着页面变化（换页、录音页换状态、转屏）重新找位置，见 placeToast
 */
export function toast(msg, { ms = 4000, action = null, onAction = null } = {}) {
  let el = $('#toast');
  if (!el) { el = h('div', { id: 'toast', role: 'status', 'aria-live': 'polite' }); document.body.appendChild(el); }
  const act = typeof action === 'string' ? { label: action, run: onAction } : action;
  const gen = ++toastGen;
  const close = () => {
    el.classList.remove('on'); el.setAttribute('inert', '');
    unwatch();
    setTimeout(() => { if (!el.classList.contains('on')) el.replaceChildren(); }, 300);
  };
  el.replaceChildren(h('span.toast-msg', null, msg));
  if (act && act.label) el.appendChild(h('button', { type: 'button', onclick: () => { clearTimeout(toastTimer); close(); if (act.run) act.run(); } }, act.label));
  el.classList.add('on');
  el.removeAttribute('inert');
  placeToast(el);
  watch(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(close, ms);
  return { close: () => { if (gen !== toastGen) return; clearTimeout(toastTimer); close(); } };
}

// 提示条要让开的按钮：手机底栏、底部按钮条（整理好了、确认导入）、顶栏（推入的页面、顶层页面）、录音页的按钮（只记文字 / 返回、停止、✕ 取消、保存后的几个按钮）。
// 页面里别的固定按钮可以加 data-toast-avoid
const TOAST_AVOID = '#tabs, .bottom-bar, .navbar, .top-bar, .n-links, .n-acts, .n-stop, .n-discard, [data-toast-avoid]';
let safeProbe = null;
/** 顶部安全区（刘海 / 灵动岛）多高：env() 只能在 CSS 里用，放一个看不见的元素量一下 */
function safeTop() {
  if (!safeProbe || !safeProbe.isConnected) {
    safeProbe = h('div', { 'aria-hidden': 'true', style: { position: 'fixed', top: '0', left: '0', width: '0', height: 'env(safe-area-inset-top, 0px)', visibility: 'hidden', pointerEvents: 'none' } });
    document.body.appendChild(safeProbe);
  }
  return safeProbe.offsetHeight || 0;
}
/**
 * 放提示条：先放在 CSS 定的底部位置；挡住了上面那些按钮就往上挪到按钮上方（一层层往上找）；
 * 下半屏都放不下（比如录音时整块都是停止键）就放到顶部安全区下面、顶上的按钮下方
 */
export function placeToast(el = $('#toast')) {
  if (!el) return;
  el.style.top = ''; el.style.bottom = '';
  el.classList.remove('at-top');
  if (!el.classList.contains('on')) return;
  const vh = window.innerHeight, gap = 8, th = el.offsetHeight, tw = el.offsetWidth;
  const left = (window.innerWidth - tw) / 2, right = left + tw;
  const rects = [...document.querySelectorAll(TOAST_AVOID)].filter(n => !el.contains(n)).map(n => n.getBoundingClientRect())
    .filter(r => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < vh && r.left < right && r.right > left);
  const hits = (top) => rects.filter(r => r.top < top + th && r.bottom > top);
  const minTop = safeTop() + gap;
  const base = vh - (parseFloat(getComputedStyle(el).bottom) || 24) - th;
  let top = base;
  for (let i = 0; i < 12 && top >= minTop; i++) {
    const hit = hits(top);
    if (!hit.length) break;
    top = Math.min(...hit.map(r => r.top)) - gap - th;
  }
  if (top >= minTop && top >= vh * 0.2) {
    if (top !== base) el.style.bottom = Math.round(vh - top - th) + 'px';
    return;
  }
  // 下面放不下：从顶上往下找
  top = minTop;
  for (let i = 0; i < 12; i++) {
    const hit = hits(top);
    if (!hit.length) break;
    top = Math.max(...hit.map(r => r.bottom)) + gap;
  }
  el.classList.add('at-top');
  el.style.bottom = 'auto';
  el.style.top = Math.round(Math.min(top, vh - th - gap)) + 'px';
}
// 显示期间：页面内容变了（换页、重画）、窗口大小变了、滚动了（吸底的按钮条位置会变）→ 下一帧重新放
let toastObs = null, toastRaf = 0;
const placeSoon = () => { if (!toastRaf) toastRaf = requestAnimationFrame(() => { toastRaf = 0; placeToast(); }); };
function watch(el) {
  if (toastObs) return;
  toastObs = new MutationObserver(muts => { if (muts.some(m => !el.contains(m.target))) placeSoon(); });
  toastObs.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('resize', placeSoon);
  window.addEventListener('scroll', placeSoon, { passive: true, capture: true });
}
function unwatch() {
  if (!toastObs) return;
  toastObs.disconnect(); toastObs = null;
  window.removeEventListener('resize', placeSoon);
  window.removeEventListener('scroll', placeSoon, { capture: true });
}

// ---------- 面板（手机上从底部弹出，宽屏居中） ----------
/**
 * sheet(内容, { title, foot: [按钮…], wide, cls, onClose, beforeClose, closeLabel })
 * 内容可以是 Node，也可以是 (sheet) => Node。返回 { el, body, close, tryClose, setTitle }。
 * beforeClose() 返回 false 时不关（比如有没保存的修改）；点遮罩、按 Esc、点 ✕ 都走 tryClose。
 */
export function sheet(content, { title = '', foot = null, wide = false, cls = '', onClose = null, beforeClose = null, closeLabel = t('common.close') } = {}) {
  const dlg = h('dialog.sheet' + (wide ? '.wide' : ''), { class: cls || null, 'aria-label': title || null });
  const bodyEl = h('div.sheet-body');
  const close = () => { if (dlg.open) dlg.close(); };
  const tryClose = () => { if (!beforeClose || beforeClose() !== false) close(); };
  const titleEl = h('h2', null, title);
  dlg.append(h('div.sheet-head', null, titleEl, h('button.icon-btn', { type: 'button', 'aria-label': closeLabel, onclick: tryClose }, icon('x'))), bodyEl);
  const api = { el: dlg, body: bodyEl, close, tryClose, setTitle: (x) => { titleEl.textContent = x; } };
  const node = typeof content === 'function' ? content(api) : content;
  if (node) bodyEl.append(node);
  if (foot && foot.length) dlg.append(h('div.sheet-foot', null, foot));
  dlg.addEventListener('cancel', e => { e.preventDefault(); tryClose(); });
  let unfit = null;
  dlg.addEventListener('close', () => { if (unfit) unfit(); dlg.remove(); if (onClose) onClose(); });
  // 点遮罩关闭：按下和松开都在遮罩上才算（在输入框里拖选文字、松手落到遮罩上不算）
  // 按坐标认「在面板外面」：面板万一被挤到屏幕外（iOS 键盘那一类），看得见的地方全是遮罩，点哪里都算外面，一定关得掉。
  // 手指抬起就关（iOS 有时不给遮罩发 click）；关了以后紧跟着的那一下 click 吞掉，免得落到面板后面的按钮上
  const outside = (e) => {
    if (e.target !== dlg) return false;
    const r = dlg.getBoundingClientRect ? dlg.getBoundingClientRect() : null;
    return !r || e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let downOut = false;
  dlg.addEventListener('pointerdown', e => { downOut = outside(e); });
  dlg.addEventListener('pointercancel', () => { downOut = false; });
  dlg.addEventListener('pointerup', e => {
    if (!downOut || !outside(e)) return;                  // 在面板里按下（比如在输入框里拖选文字）、松手落到外面：不算
    downOut = false;                                      // 这一下处理过了：后面的 click 不再问一遍（有没保存的修改时只问一次）
    const was = dlg.open;
    tryClose();
    if (was && !dlg.open) swallowClick();
  });
  dlg.addEventListener('click', e => { if (downOut && outside(e) && dlg.open) tryClose(); downOut = false; });   // 没有 pointerup 的时候
  document.body.appendChild(dlg);
  dlg.showModal();
  unfit = fitSheet(dlg);
  return api;
}
/** 关掉面板以后 400 毫秒内的下一个 click 不算（是关面板那一下补发的，落在面板后面的按钮上会误点） */
function swallowClick() {
  const w = window;
  const stop = (e) => { e.stopPropagation(); e.preventDefault(); off(); };
  const off = () => { clearTimeout(timer); w.removeEventListener('click', stop, true); };
  const timer = setTimeout(off, 400);
  w.addEventListener('click', stop, true);
}
/**
 * 手机上的面板贴着「看得见的区域」的底边：iOS 弹出键盘时看得见的区域（visualViewport）变矮、还会被整个往下推，
 * 键盘收起来以后偶尔推不回来——面板贴着的是整页的底边，就跑到屏幕外面去了（遮罩挡着，别的也点不了）。
 * 开着的时候跟着 visualViewport 算：离整页底边差多少（--sheet-kb，键盘那么高）、看得见的有多高（--sheet-vh）；styles.css 手机那段用这两个。→ 停止跟着
 */
function fitSheet(dlg) {
  const vv = window.visualViewport;
  if (!vv || !vv.addEventListener) return null;
  const fit = () => {
    if (!dlg.open) return;
    dlg.style.setProperty('--sheet-kb', Math.max(0, Math.round(window.innerHeight - (vv.offsetTop + vv.height))) + 'px');
    dlg.style.setProperty('--sheet-vh', Math.round(vv.height) + 'px');
  };
  vv.addEventListener('resize', fit);
  vv.addEventListener('scroll', fit);
  fit();
  return () => { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); };
}
/** house-ledger 的写法：openSheet({ title, body, foot, wide, onClose, beforeClose }) */
export const openSheet = (o = {}) => sheet(o.body, o);

let confirmSeq = 0;
/**
 * 确认框 → Promise<boolean>
 * confirmDialog('确定删除？') 或 confirmDialog({ title, message, confirmLabel, cancelLabel, danger })
 * 读屏打开时要听得到问的是什么：有标题时标题是名字、那句话是说明（aria-describedby）；只有一句话时那句话就是名字（aria-labelledby）。
 * 焦点先给确认按钮；会删东西、放弃修改的（danger）先给「取消」：连按两下回车不会直接删掉（和 PickNest 等几个 App 一样）
 */
export function confirmDialog(opts) {
  const o = typeof opts === 'string' ? { message: opts } : (opts || {});
  return new Promise(resolve => {
    let answer = false;
    const msgId = 'confirm-msg-' + (++confirmSeq);
    const cancel = h('button.btn', { type: 'button', onclick: () => s.close() }, o.cancelLabel || t('common.cancel'));
    const ok = h('button.btn' + (o.danger ? '.danger-fill' : '.primary'), { type: 'button', onclick: () => { answer = true; s.close(); } }, o.confirmLabel || t('common.confirm'));
    const s = sheet(o.message ? h('p.confirm-msg', { id: msgId }, o.message) : null, {
      title: o.title || '', cls: 'confirm',
      onClose: () => resolve(answer),
      foot: [cancel, ok],
    });
    if (o.message) {
      if (o.title) s.el.setAttribute('aria-describedby', msgId);
      else { s.el.removeAttribute('aria-label'); s.el.setAttribute('aria-labelledby', msgId); }
    }
    (o.danger ? cancel : ok).focus();
  });
}

/** 复制文字（不行就退回到选中文本框） → Promise<boolean> */
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* 退回下面的办法 */ }
  const ta = h('textarea', { style: { position: 'fixed', opacity: '0', top: '0' }, readonly: true });
  ta.value = text; document.body.appendChild(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  ta.remove();
  return ok;
}

/** 下载一个文件：data 是 Blob 或字符串 */
export function download(name, data, type = 'application/octet-stream') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name, hidden: true });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/**
 * 长按：按住 ms 毫秒触发 fn；按住期间元素带 .pressing（CSS 可以画进度）。返回解除函数。
 * 键盘：按住空格 / 回车同样计时。
 */
export function longPress(el, fn, ms = 1000) {
  let timer = null;
  const start = (e) => {
    if (e.type === 'pointerdown' && e.button !== 0) return;
    if (e.type === 'keydown' && (e.repeat || (e.key !== ' ' && e.key !== 'Enter'))) return;
    if (e.type === 'keydown') e.preventDefault();
    clearTimeout(timer); el.classList.add('pressing');
    timer = setTimeout(() => { timer = null; el.classList.remove('pressing'); fn(); }, ms);
  };
  const stop = () => { clearTimeout(timer); timer = null; el.classList.remove('pressing'); };
  const noMenu = e => e.preventDefault();
  const evs = [['pointerdown', start], ['keydown', start], ['pointerup', stop], ['pointerleave', stop], ['pointercancel', stop], ['keyup', stop], ['blur', stop], ['contextmenu', noMenu]];
  for (const [k, f] of evs) el.addEventListener(k, f);
  return () => { stop(); for (const [k, f] of evs) el.removeEventListener(k, f); };
}
