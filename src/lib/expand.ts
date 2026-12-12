/**
 * 双击展开的共享元素动画（图片从卡片位置"放大"到全屏）。
 *
 * 不走 React 状态：卡片在墙上、详情页是另一棵子树，跨路由传 rect 只能靠模块级
 * 变量 + 时间窗。`beginExpand` 打开一个 ~500ms 的窗口，详情页首帧用 `expanding()`
 * 判断要不要把自己的内容先蒙住（StrictMode 双挂载下两次读到的都是同一个窗口，
 * 不会像"读后即焚"那样第二次拿不到）。
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const SLIDE_MS = 420;
let windowUntil = 0;
let activeClone: HTMLImageElement | null = null;
let activeAnimation: Animation | null = null;
let activeTimer = 0;

function removeActiveClone(): void {
  if (activeTimer) window.clearTimeout(activeTimer);
  activeTimer = 0;
  if (activeAnimation) {
    activeAnimation.onfinish = null;
    activeAnimation.oncancel = null;
    activeAnimation.cancel();
    activeAnimation = null;
  }
  if (activeClone) {
    activeClone.remove();
    activeClone = null;
  }
}

export function beginExpand(): void {
  windowUntil = performance.now() + SLIDE_MS + 80;
}

/** 详情页首帧是否处于展开窗口内（ true 时先蒙住真实内容，等飞行的克隆图落位）。 */
export function expanding(): boolean {
  return performance.now() < windowUntil;
}

/**
 * 真实内容揭示的延迟：对齐飞行时钟的 380ms（克隆 420ms 落位）。
 * 用挂载时刻反推延迟，挂载抖动不会把揭示推到晚于克隆落位（空窗来源）。
 */
export function expandRevealDelay(): number {
  return Math.max(0, windowUntil - 120 - performance.now());
}

/** 路由离开详情或下一次展开开始：立即移除飞行中的克隆图，并关闭展开窗口。 */
export function cancelExpand(): void {
  removeActiveClone();
  windowUntil = 0;
}

/** contain 模式下图片实际占用的矩形；(offsetX, offsetY) 用于详情让开侧栏检查器后的内容区。 */
export function containRect(
  nw: number,
  nh: number,
  vw: number,
  vh: number,
  offsetX = 0,
  offsetY = 0,
): Rect {
  if (!nw || !nh || !vw || !vh) return { x: offsetX, y: offsetY, w: vw, h: vh };
  const scale = Math.min(vw / nw, vh / nh);
  const w = nw * scale;
  const h = nh * scale;
  return { x: offsetX + (vw - w) / 2, y: offsetY + (vh - h) / 2, w, h };
}

/**
 * 一张克隆图从卡片矩形飞到全屏 contain 矩形。
 * 用 object-fit:cover：起点和卡片完全一致（卡片也是 cover 裁切），
 * 终点矩形的宽高比等于原图，cover 退化成 contain，落位与详情页严丝合缝。
 */
export function flyImage(src: string, from: Rect, to: Rect): void {
  if (typeof document === 'undefined') return;
  // 连续打开/返回时上一张克隆图不能留在页面上变成幽灵。
  removeActiveClone();
  const clone = document.createElement('img');
  clone.src = src;
  clone.alt = '';
  clone.setAttribute('aria-hidden', 'true');
  // 仅走合成层（等比 transform + clip-path）：不逐帧改 left/top/width/height，
  // 也不做非等比 scale(sx, sy) 拉伸画面；0px 直角与卡片、详情页完全一致。
  const safeToW = Math.max(1, to.w);
  const safeToH = Math.max(1, to.h);
  const startScale = Math.max(from.w / safeToW, from.h / safeToH, 0.01);
  const scaledW = safeToW * startScale;
  const scaledH = safeToH * startScale;
  const startX = from.x + (from.w - scaledW) / 2;
  const startY = from.y + (from.h - scaledH) / 2;
  const insetX = Math.max(0, (scaledW - from.w) / 2 / startScale);
  const insetY = Math.max(0, (scaledH - from.h) / 2 / startScale);
  const startClip = `inset(${insetY}px ${insetX}px ${insetY}px ${insetX}px)`;
  const endClip = 'inset(0px 0px 0px 0px)';
  clone.style.cssText =
    'position:fixed;left:0;top:0;margin:0;z-index:200;object-fit:cover;pointer-events:none;' +
    'border-radius:0;transform-origin:0 0;will-change:transform,clip-path;backface-visibility:hidden;' +
    `width:${safeToW}px;height:${safeToH}px;` +
    `transform:translate3d(${startX}px,${startY}px,0) scale(${startScale});` +
    `clip-path:${startClip};`;
  document.body.appendChild(clone);
  activeClone = clone;
  const animation = clone.animate(
    [
      {
        transform: `translate3d(${startX}px,${startY}px,0) scale(${startScale})`,
        clipPath: startClip,
        borderRadius: '0px',
      },
      {
        transform: `translate3d(${to.x}px,${to.y}px,0) scale(1)`,
        clipPath: endClip,
        borderRadius: '0px',
      },
    ],
    { duration: SLIDE_MS, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' },
  );
  activeAnimation = animation;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    if (activeAnimation === animation) activeAnimation = null;
    if (activeClone === clone) activeClone = null;
    if (activeTimer) window.clearTimeout(activeTimer);
    activeTimer = 0;
    clone.remove();
  };
  animation.onfinish = finish;
  animation.oncancel = finish;
  // 兜底：headless 下 rAF 被节流时 onfinish 可能迟迟不来。
  activeTimer = window.setTimeout(finish, SLIDE_MS + 300);
}
