/**
 * 与 styles.css 的 900px 断点一致：≤900 时导航收成图标，检查器改底部 sheet。
 *
 * 这里曾还有 RAIL_WIDE / RAIL_COLLAPSED / INSPECTOR_WIDTH 与 readLayoutMetrics()，
 * 与 CSS 变量重复且零调用（D5），已删除：JS 侧不再复制一份几何常量，
 * 需要宽度的地方一律读计算样式（--rail-w / --inspector-w）。
 */
export const NARROW_BREAKPOINT = 900;
