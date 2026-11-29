/**
 * 吉尔总控中心 - 桌面悬浮球一键沿边防重叠排布 & 视口防丢失钳制 (AutoArranger)
 */

const BAND_PRIORITY = { top: 3, mid: 2, low: 1 };

export class AutoArranger {
    constructor({ storage, detector, styleEngine }) {
        this.storage = storage;
        this.detector = detector;
        this.styleEngine = styleEngine;
    }

    /**
     * 将当前在线且留在桌面的所有悬浮球（含处于浮动球形态的吉尔母球自身），
     * 按图层优先级沿屏幕左/右边缘整齐排队（像素级对齐且绝不重叠）
     */
    arrangeDesktopBalls(sideOverride = null) {
        const global = this.storage.state.global;
        const side = sideOverride || global.arrangeSide || 'right';
        const gap = Number(global.arrangeGap) || 12;
        const startTop = Number(global.arrangeStartTop) || 92;
        const edgeMargin = 14;
        const bottomReserve = 86;

        const deviceLayout = this.storage.getDeviceLayout();
        const includeLauncherBall = (deviceLayout.launcherMode || 'ball') === 'ball';

        // 收集所有在线桌面球与处于浮动球形态的吉尔母球，按统一图层带 + order 降序排队
        const arrangeEntries = [];
        if (includeLauncherBall) {
            const rawOrder = Number(deviceLayout.launcherOrder);
            arrangeEntries.push({
                isSelf: true,
                layerBand: deviceLayout.launcherLayerBand || 'top',
                order: Number.isFinite(rawOrder) && rawOrder > 0 ? rawOrder : 450,
            });
        }
        for (const [ballId, el] of this.detector.onlineMap.entries()) {
            const item = deviceLayout.items[ballId];
            if (!item || item.placement !== 'desktop') continue;
            arrangeEntries.push({
                isSelf: false,
                ballId,
                el,
                item,
                layerBand: item.layerBand || 'low',
                order: Number(item.order) || 0,
            });
        }

        if (arrangeEntries.length === 0) return 0;

        arrangeEntries.sort((a, b) => {
            const bpDiff = (BAND_PRIORITY[b.layerBand] || 1) - (BAND_PRIORITY[a.layerBand] || 1);
            if (bpDiff !== 0) return bpDiff;
            return b.order - a.order;
        });

        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const maxY = Math.max(startTop + 120, vh - bottomReserve);

        let curTop = startTop;
        let colOffset = 0;
        let maxColWidth = 0;
        let arrangedCount = 0;

        for (const entry of arrangeEntries) {
            let visW;
            let visH;
            if (entry.isSelf) {
                const sz = Math.min(76, Math.max(36, Number(deviceLayout.launcherSize) || 54));
                visW = sz;
                visH = sz;
            } else {
                const raw = this.styleEngine.measureRawSize(entry.ballId, entry.el);
                const scale = Number(entry.item.scale) || 1;
                visW = raw ? Math.max(28, Math.round(raw.width * scale)) : 48;
                visH = raw ? Math.max(28, Math.round(raw.height * scale)) : 48;
            }

            // 超出当前列底端则换到内侧新列
            if (curTop + visH > maxY && curTop > startTop) {
                curTop = startTop;
                colOffset += maxColWidth + gap;
                maxColWidth = 0;
            }

            const itemMargin = (!entry.isSelf && entry.item?.edgeTuck && colOffset === 0) ? 2 : edgeMargin;
            const left =
                side === 'left'
                    ? itemMargin + colOffset
                    : Math.max(itemMargin, vw - itemMargin - visW - colOffset);

            if (entry.isSelf) {
                const clampedTop = Math.min(Math.max(16, curTop), Math.max(16, vh - visH - 16));
                const topPercent = Number((((clampedTop + visH / 2) / Math.max(1, vh)) * 100).toFixed(2));
                if (colOffset > 0) {
                    const xPercent = Number((((left + visW / 2) / Math.max(1, vw)) * 100).toFixed(2));
                    deviceLayout.launcherPos = { side: 'free', topPercent, xPercent, x: null, y: null };
                } else {
                    deviceLayout.launcherPos = { side, topPercent, xPercent: null, x: null, y: null };
                }
            } else {
                entry.item.customPos = {
                    left: Math.round(left),
                    top: Math.round(curTop),
                };
            }

            curTop += visH + gap;
            if (visW > maxColWidth) maxColWidth = visW;
            arrangedCount++;
        }

        this.storage.state.global.arrangeSide = side;
        this.storage.save('auto-arrange');
        return arrangedCount;
    }

    /**
     * 清除所有桌面球的自定义固定坐标，交还给原插件默认定位
     */
    clearCustomPositions() {
        const deviceLayout = this.storage.getDeviceLayout();
        let count = 0;
        for (const item of Object.values(deviceLayout.items)) {
            if (!item || !item.customPos) continue;
            // 若该球正在使用吉尔接管停靠（自由停放 / 自动贴边 / 贴边半埋），仅解除非接管球的排布锁
            const isManaged = item.dockMode === 'free' || item.dockMode === 'snap' || Boolean(item.edgeTuck);
            if (!isManaged) {
                item.customPos = null;
                count++;
            }
        }
        if (count > 0) this.storage.save('clear-positions');
        return count;
    }

    /**
     * 视口边界钳制：窗口缩放或手机横竖屏切换时，自动把飞出屏幕外的桌面保留球拽回可视区域
     * 注意：绝不把“原本由原插件自行贴边半隐藏（如柏宝书右边缘探头）”的自由球误判出界并强行写死 customPos！
     */
    clampDesktopBallsToViewport() {
        const deviceLayout = this.storage.getDeviceLayout();
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const margin = 8;
        let clamped = 0;

        for (const [ballId, el] of this.detector.onlineMap.entries()) {
            const item = deviceLayout.items[ballId];
            if (!item || item.placement !== 'desktop') continue;
            const rect = el.getBoundingClientRect();
            if (!rect.width && !rect.height) continue;

            if (item.customPos && typeof item.customPos.left === 'number' && typeof item.customPos.top === 'number') {
                // 已经由“沿边理球”或停靠接管设置坐标的球：缩放窗口时按视口安全区平滑回夹（半埋球贴紧 2px，普通球留 8px）
                const m = item.edgeTuck ? 2 : margin;
                const maxLeft = Math.max(m, vw - rect.width - m);
                const maxTop = Math.max(margin, vh - rect.height - margin);
                const safeLeft = Math.round(Math.min(Math.max(m, item.customPos.left), maxLeft));
                const safeTop = Math.round(Math.min(Math.max(margin, item.customPos.top), maxTop));
                if (safeLeft !== item.customPos.left || safeTop !== item.customPos.top) {
                    item.customPos = { left: safeLeft, top: safeTop };
                    clamped++;
                }
                continue;
            }

            // 未设置 customPos 的原插件自由球：仅在彻底完全飞出屏幕不可见（<2px）时才介入兜底救援
            const completelyLost =
                rect.right < 2 ||
                rect.left > vw - 2 ||
                rect.bottom < 2 ||
                rect.top > vh - 2;

            if (completelyLost) {
                const safeLeft = Math.min(Math.max(margin, rect.left), Math.max(margin, vw - rect.width - margin));
                const safeTop = Math.min(Math.max(margin, rect.top), Math.max(margin, vh - rect.height - margin));
                item.customPos = {
                    left: Math.round(safeLeft),
                    top: Math.round(safeTop),
                };
                clamped++;
            }
        }

        if (clamped > 0) {
            this.styleEngine.applyAll();
            this.storage.save('viewport-clamp');
        }
        return clamped;
    }
}
