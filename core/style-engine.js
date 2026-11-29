/**
 * 吉尔总控中心 - 零闪屏样式编译与视觉调度引擎 (StyleEngine)
 * 职责：
 * - 启动 0ms 静态 <style> 预注入（彻底消除刷新满屏闪现）
 * - 三态归属（桌面独立保留 / 收进聚合原地隐身 / 彻底隐藏）
 * - 3 个层级带 + PS 图层排序 z-index 映射 + 抵抗原插件 JS 强抢 z-index
 * - 独立 CSS `scale` 缩放 + 自动贴边锚点 + 一键反算统一视觉尺寸
 * - 闲置半透明 / 闲置自动缩小 + 悬停/轻触平滑恢复
 * - 隐藏态暂停 CSS 动画与关闭毛玻璃以减轻手机 GPU 渲染压力
 * - 桌面独立球上层视觉图标覆写（保留原球角标/DOM）
 */

const PREFLIGHT_STYLE_ID = 'jier-hub-preflight-style';
const RUNTIME_STYLE_ID = 'jier-hub-runtime-style';
const SHADOW_STYLE_ID = 'jier-hub-shadow-style';

const ICON_OVERLAY_CSS = `
    [data-jier-icon-overridden="true"] {
        position: fixed;
        color: transparent !important;
        -webkit-text-fill-color: transparent !important;
        font-size: 0 !important;
        text-shadow: none !important;
        background-image: none !important;
    }
    [data-jier-icon-overridden="true"]::before,
    [data-jier-icon-overridden="true"]::after {
        opacity: 0 !important;
    }
    [data-jier-icon-overridden="true"] > *:not(.jier-custom-icon-overlay):not([class*="badge"]):not([class*="count"]):not([class*="dot"]) {
        opacity: 0 !important;
    }
    [data-jier-icon-strip-frame="true"],
    [data-jier-icon-strip-frame="true"]:hover,
    [data-jier-icon-strip-frame="true"]:focus,
    [data-jier-icon-strip-frame="true"]:active {
        background: transparent !important;
        background-color: transparent !important;
        background-image: none !important;
        border: none !important;
        border-color: transparent !important;
        outline: none !important;
        box-shadow: none !important;
        backdrop-filter: none !important;
        -webkit-backdrop-filter: none !important;
        overflow: visible !important;
    }
    .jier-custom-icon-overlay {
        position: absolute !important;
        inset: 0 !important;
        display: flex !important;
        align-items: center !important;
        justify-content: center !important;
        pointer-events: none !important;
        border-radius: inherit !important;
        overflow: hidden !important;
        color: #f7efe5 !important;
        z-index: 2 !important;
    }
    [data-jier-icon-strip-frame="true"] > .jier-custom-icon-overlay {
        overflow: visible !important;
    }
    .jier-custom-icon-overlay .jier-ov-img {
        width: 100% !important;
        height: 100% !important;
        object-fit: cover !important;
        border-radius: inherit !important;
    }
    [data-jier-icon-strip-frame="true"] > .jier-custom-icon-overlay .jier-ov-img {
        object-fit: contain !important;
        border-radius: 0 !important;
        filter: drop-shadow(0 4px 10px rgba(0, 0, 0, 0.42)) !important;
    }
    .jier-custom-icon-overlay .jier-ov-emoji {
        font-size: 22px !important;
        line-height: 1 !important;
        color: initial !important;
    }
    .jier-custom-icon-overlay .jier-ov-fa {
        font-size: 18px !important;
        color: #fff !important;
    }
    [data-jier-managed-pos="true"] {
        right: auto !important;
        bottom: auto !important;
        margin: 0 !important;
        transform: none !important;
        touch-action: none !important;
        transition: left 0.24s cubic-bezier(0.22, 1, 0.36, 1), top 0.24s cubic-bezier(0.22, 1, 0.36, 1), translate 0.26s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease, scale 0.2s ease !important;
    }
    [data-jier-managed-pos="true"]:not([data-jier-tuck-side]) {
        translate: none !important;
    }
    [data-jier-tuck-side="left"] {
        translate: -52% 0 !important;
    }
    [data-jier-tuck-side="right"] {
        translate: 52% 0 !important;
    }
    [data-jier-tuck-side][data-jier-touch-active="true"],
    [data-jier-tuck-side][data-jier-dragging="true"] {
        translate: 0 0 !important;
    }
    @media (hover: hover) and (pointer: fine) {
        [data-jier-tuck-side]:hover,
        [data-jier-tuck-side]:focus-visible {
            translate: 0 0 !important;
        }
    }
    [data-jier-dragging="true"] {
        transition: none !important;
        cursor: grabbing !important;
    }
`;

/**
 * 3 个垂直层级带的 z-index 基线：
 * - low: 低于酒馆设置抽屉 (通常 3000+)，打开设置时自动让路
 * - mid: 位于常规抽屉之上，低于系统确认弹窗 (通常 9000+)
 * - top: 最高置顶带（低于本插件自身控制台 21600+）
 */
export const LAYER_BAND_BASE = {
    low: 40,
    mid: 4500,
    top: 2147483000,
};

function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
}

function escapeCssUrl(url) {
    return String(url || '').replace(/["\\()\r\n]/g, '');
}

export class StyleEngine {
    constructor({ host, storage, detector }) {
        this.host = host;
        this.storage = storage;
        this.detector = detector;
        /** @type {Map<string, MutationObserver>} 针对在线桌面球防 JS 硬抢 z-index 的轻量监听 */
        this.zGuardObservers = new Map();
        /** @type {WeakSet<HTMLElement>} 手机轻触恢复闲置态监听 */
        this.touchRestoreBound = new WeakSet();
        /** @type {Map<HTMLElement, { timer: number | null, outsideHandler: Function | null }>} 统一轻触唤醒状态管理（闲置恢复 + 半埋探出防误触） */
        this.touchWakeMap = new Map();
        /** @type {Map<HTMLElement, { ballId: string, handler: Function }>} 沿边排布后真实拖拽自动解锁监听 */
        this.dragUnlockHandlers = new Map();
        /** @type {Map<HTMLElement, { ballId: string, onDown: Function }>} 吉尔接管停靠模式拖拽与防误触监听 */
        this.managedDragHandlers = new Map();
        /** @type {Set<ShadowRoot>} 已注入内部样式表的 open ShadowRoot 集合 */
        this.managedShadowRoots = new Set();
    }

    /**
     * 当桌面球处于“沿边理球”锁定坐标 (customPos) 时，一旦用户真实拖动超过 4px，
     * 立即自动撤销 left/top !important 锁定，让原插件自身的拖拽逻辑丝滑接管（单击不解锁）
     */
    _syncDragUnlock(ballId, el, hasCustomPos) {
        if (!el) return;
        const existing = this.dragUnlockHandlers.get(el);
        if (!hasCustomPos) {
            if (existing) {
                try { el.removeEventListener('pointerdown', existing.handler, true); } catch {}
                this.dragUnlockHandlers.delete(el);
            }
            return;
        }
        if (existing && existing.ballId === ballId) return;
        if (existing) {
            try { el.removeEventListener('pointerdown', existing.handler, true); } catch {}
            this.dragUnlockHandlers.delete(el);
        }

        const onPointerDown = (e) => {
            if (!e.isTrusted) return;
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            const curItem = this.storage.getDeviceLayout().items[ballId];
            if (!curItem?.customPos) return;

            // 若原球通过内联 style.left/top (px) 计算拖动起点（如双马尾、绘梨衣），在 mousedown 前先同步为当前可视位置，避免解锁瞬间瞬移回老位置
            try {
                const rect = el.getBoundingClientRect();
                if (el.style.left && /^-?\d+(\.\d+)?px$/i.test(el.style.left.trim())) {
                    el.style.left = `${Math.round(rect.left)}px`;
                }
                if (el.style.top && /^-?\d+(\.\d+)?px$/i.test(el.style.top.trim())) {
                    el.style.top = `${Math.round(rect.top)}px`;
                }
            } catch {}

            const startX = e.clientX;
            const startY = e.clientY;
            const pid = e.pointerId;

            const cleanup = () => {
                window.removeEventListener('pointermove', onMove, true);
                window.removeEventListener('pointerup', cleanup, true);
                window.removeEventListener('pointercancel', cleanup, true);
                el.removeEventListener('pointermove', onMove, true);
                el.removeEventListener('pointerup', cleanup, true);
                el.removeEventListener('pointercancel', cleanup, true);
            };
            const onMove = (me) => {
                if (!me.isTrusted || me.pointerId !== pid) return;
                if (Math.hypot(me.clientX - startX, me.clientY - startY) > 4) {
                    cleanup();
                    const item = this.storage.getDeviceLayout().items[ballId];
                    if (item && item.customPos) {
                        item.customPos = null;
                        this.applyAll();
                        this.storage.save('drag-unlock');
                    }
                }
            };

            window.addEventListener('pointermove', onMove, true);
            window.addEventListener('pointerup', cleanup, true);
            window.addEventListener('pointercancel', cleanup, true);
            el.addEventListener('pointermove', onMove, true);
            el.addEventListener('pointerup', cleanup, true);
            el.addEventListener('pointercancel', cleanup, true);
        };

        el.addEventListener('pointerdown', onPointerDown, true);
        this.dragUnlockHandlers.set(el, { ballId, handler: onPointerDown });
    }

    _clearAllDragUnlocks() {
        for (const [el, rec] of this.dragUnlockHandlers.entries()) {
            try { el.removeEventListener('pointerdown', rec.handler, true); } catch {}
        }
        this.dragUnlockHandlers.clear();
    }

    /**
     * 统一唤醒桌面球（解除半埋/闲置态并在超时或点击外部后自动收回）
     */
    _wakeTouchActive(el, durationMs = 3200, { dismissOnOutside = true } = {}) {
        if (!el || !el.isConnected) return;
        this._clearTouchActive(el, false);
        el.setAttribute('data-jier-touch-active', 'true');
        let outsideHandler = null;
        if (dismissOnOutside) {
            outsideHandler = (ev) => {
                const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
                if (path.includes(el) || ev.target === el || el.contains(ev.target)) return;
                this._clearTouchActive(el, true);
            };
            document.addEventListener('pointerdown', outsideHandler, true);
        }
        const timer = setTimeout(() => {
            this._clearTouchActive(el, true);
        }, durationMs);
        this.touchWakeMap.set(el, { timer, outsideHandler });
    }

    _clearTouchActive(el, removeAttr = true) {
        if (!el) return;
        const rec = this.touchWakeMap.get(el);
        if (rec) {
            if (rec.timer) clearTimeout(rec.timer);
            if (rec.outsideHandler) {
                try { document.removeEventListener('pointerdown', rec.outsideHandler, true); } catch {}
            }
            this.touchWakeMap.delete(el);
        }
        if (removeAttr) {
            try { el.removeAttribute('data-jier-touch-active'); } catch {}
        }
    }

    _clearAllTouchWakes() {
        for (const el of Array.from(this.touchWakeMap.keys())) {
            this._clearTouchActive(el, true);
        }
    }

    /**
     * 判断某桌面球是否处于吉尔接管定位态（自由停放 / 自动贴边 / 贴边半埋）
     */
    isManagedDock(item) {
        return Boolean(item && (item.dockMode === 'free' || item.dockMode === 'snap' || item.edgeTuck));
    }

    /**
     * 计算桌面球当前的可视宽高（用于贴边对齐与半埋判定）
     */
    _getVisualBoxSize(ballId, el, item) {
        const raw = this.measureRawSize(ballId, el);
        const scale = Number(item?.scale) || 1;
        if (raw) {
            return {
                width: Math.max(24, Math.round(raw.width * scale)),
                height: Math.max(24, Math.round(raw.height * scale)),
            };
        }
        try {
            const r = el?.getBoundingClientRect?.();
            if (r && r.width > 0 && r.height > 0) {
                return { width: Math.round(r.width), height: Math.round(r.height) };
            }
        } catch {}
        return { width: 48, height: 48 };
    }

    /**
     * 根据停靠模式与当前位置，计算贴边半埋方向（'left' | 'right' | null）
     */
    _computeTuckSide(ballId, el, item) {
        if (!item?.edgeTuck || !item?.customPos) return null;
        const vw = window.innerWidth || 1280;
        const { width: visW } = this._getVisualBoxSize(ballId, el, item);
        const left = Number(item.customPos.left);
        if (!Number.isFinite(left)) return null;
        if (item.dockMode === 'snap') {
            return left + visW / 2 < vw / 2 ? 'left' : 'right';
        }
        // 自由停放模式：仅当球停靠在靠近左/右屏边 28px 内时触发半埋，放屏幕中间不半埋
        if (left <= 28) return 'left';
        if (vw - (left + visW) <= 28) return 'right';
        return null;
    }

    /**
     * 为单个桌面悬浮球应用停靠模式与贴边半埋设置（自动采样/钳制坐标、贴边对齐与平滑触发半埋）
     */
    applyBallDockConfig(ballId, { dockMode = undefined, edgeTuck = undefined, silentSave = false } = {}) {
        const deviceLayout = this.storage.getDeviceLayout();
        const item = deviceLayout.items[ballId];
        if (!item) return false;
        const el = this.detector.onlineMap.get(ballId);

        let nextMode = dockMode !== undefined ? dockMode : item.dockMode || 'native';
        let nextTuck = edgeTuck !== undefined ? Boolean(edgeTuck) : Boolean(item.edgeTuck);

        // 防呆联动：在「原插件默认」下直接勾选「贴边半埋」时，自动切为「自动贴边」使其立刻贴边并触发半埋
        if (edgeTuck === true && dockMode === undefined && nextMode === 'native') {
            nextMode = 'snap';
        }
        // 切回「原插件默认」时彻底归还位置控制权，关闭吉尔半埋
        if (dockMode === 'native') {
            nextTuck = false;
            item.dockMode = 'native';
            item.edgeTuck = false;
            item.customPos = null;
            if (el) {
                el.removeAttribute('data-jier-managed-pos');
                el.removeAttribute('data-jier-tuck-side');
                el.removeAttribute('data-jier-dragging');
                this._clearTouchActive(el, true);
            }
            if (!silentSave) this.storage.save('dock-config');
            return true;
        }

        item.dockMode = nextMode;
        item.edgeTuck = nextTuck;

        // 采样并规范化可视坐标（若原插件此前把球半埋出界，立刻拽回完整可视区）
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 800;
        const { width: visW, height: visH } = this._getVisualBoxSize(ballId, el, item);
        let curLeft = item.customPos?.left;
        let curTop = item.customPos?.top;
        if (typeof curLeft !== 'number' || typeof curTop !== 'number') {
            if (el && el.isConnected) {
                const r = el.getBoundingClientRect();
                curLeft = r.left;
                curTop = r.top;
            } else {
                curLeft = vw - visW - 14;
                curTop = Math.round(vh * 0.5);
            }
        }

        let finalLeft;
        const finalTop = clamp(Math.round(curTop), 8, Math.max(8, vh - visH - 8));
        if (nextMode === 'snap') {
            const side = curLeft + visW / 2 < vw / 2 ? 'left' : 'right';
            const edgeM = nextTuck ? 2 : 10;
            finalLeft = side === 'left' ? edgeM : Math.max(edgeM, vw - visW - edgeM);
        } else {
            const minM = nextTuck ? 2 : 6;
            finalLeft = clamp(Math.round(curLeft), minM, Math.max(minM, vw - visW - minM));
            if (nextTuck) {
                if (finalLeft <= 28) finalLeft = 2;
                else if (vw - (finalLeft + visW) <= 28) finalLeft = Math.max(2, vw - visW - 2);
            }
        }

        item.customPos = { left: Math.round(finalLeft), top: Math.round(finalTop) };

        // 若启用了半埋且处于贴边位，先短暂展露 750ms 完成贴边动画后再优雅半埋
        if (el && nextTuck) {
            this._wakeTouchActive(el, 750, { dismissOnOutside: false });
        } else if (el && !nextTuck) {
            this._clearTouchActive(el, true);
        }

        if (!silentSave) this.storage.save('dock-config');
        return true;
    }

    /**
     * 为吉尔接管态的桌面球绑定统一拖拽接管、自动贴边、贴边半埋与手机端防误触（首次轻触仅探出、二次轻触才打开）
     */
    _syncManagedDrag(ballId, el, isManaged) {
        if (!el) return;
        const existing = this.managedDragHandlers.get(el);
        if (!isManaged) {
            if (existing) {
                try { el.removeEventListener('pointerdown', existing.onDown, true); } catch {}
                this.managedDragHandlers.delete(el);
            }
            el.removeAttribute('data-jier-managed-pos');
            el.removeAttribute('data-jier-tuck-side');
            el.removeAttribute('data-jier-dragging');
            return;
        }
        if (existing && existing.ballId === ballId) return;
        if (existing) {
            try { el.removeEventListener('pointerdown', existing.onDown, true); } catch {}
            this.managedDragHandlers.delete(el);
        }

        let syntheticCancel = false;
        let suppressClickUntil = 0;

        const blockTrailingMouseClick = (ev) => {
            if (!ev.isTrusted) return;
            if (Date.now() <= suppressClickUntil) {
                ev.preventDefault();
                ev.stopImmediatePropagation();
            }
        };

        const onDown = (e) => {
            if (!e.isTrusted) return;
            if (e.pointerType === 'mouse' && e.button !== 0) return;

            const deviceLayout = this.storage.getDeviceLayout();
            const curItem = deviceLayout.items[ballId];
            if (!this.isManagedDock(curItem)) return;

            const isTouchGuard = e.pointerType === 'touch' || e.pointerType === 'pen' || this.storage.currentDevice === 'mobile';
            const isTuckedSleeping =
                isTouchGuard &&
                el.hasAttribute('data-jier-tuck-side') &&
                !el.hasAttribute('data-jier-touch-active');

            // 手机端半埋防误触：首次按下沉睡半埋球时立即阻断原插件按下事件，防止意外触发打开
            if (isTuckedSleeping) {
                e.preventDefault();
                e.stopImmediatePropagation();
                suppressClickUntil = Date.now() + 500;
            }

            const vw = window.innerWidth || 1280;
            const vh = window.innerHeight || 800;
            const { width: visW, height: visH } = this._getVisualBoxSize(ballId, el, curItem);
            const rect = el.getBoundingClientRect();
            const startLeft = typeof curItem.customPos?.left === 'number' ? curItem.customPos.left : Math.round(rect.left);
            const startTop = typeof curItem.customPos?.top === 'number' ? curItem.customPos.top : Math.round(rect.top);
            const startX = e.clientX;
            const startY = e.clientY;
            const pid = e.pointerId;
            let moved = false;
            let lastLeft = startLeft;
            let lastTop = startTop;

            const cleanup = () => {
                window.removeEventListener('pointermove', onMove, true);
                window.removeEventListener('pointerup', onUp, true);
                window.removeEventListener('pointercancel', onUp, true);
                window.removeEventListener('mousemove', blockTrailingMouseClick, true);
                window.removeEventListener('mouseup', blockTrailingMouseClick, true);
                window.removeEventListener('click', blockTrailingMouseClick, true);
            };

            const onMove = (me) => {
                if (!me.isTrusted || me.pointerId !== pid) return;
                const dx = me.clientX - startX;
                const dy = me.clientY - startY;
                if (!moved && Math.hypot(dx, dy) > 5) {
                    moved = true;
                    el.setAttribute('data-jier-dragging', 'true');
                    el.removeAttribute('data-jier-tuck-side');
                    // 优雅通知原插件取消其自身手势追踪，防止残留 dragging 样式
                    if (!isTuckedSleeping) {
                        syntheticCancel = true;
                        try {
                            el.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, cancelable: false, composed: true, pointerId: pid }));
                        } catch {}
                        syntheticCancel = false;
                    }
                    suppressClickUntil = Date.now() + 800;
                }
                if (!moved) return;

                me.preventDefault();
                me.stopImmediatePropagation();
                lastLeft = clamp(Math.round(startLeft + dx), 2, Math.max(2, vw - visW - 2));
                lastTop = clamp(Math.round(startTop + dy), 6, Math.max(6, vh - visH - 6));
                el.style.setProperty('left', `${lastLeft}px`, 'important');
                el.style.setProperty('top', `${lastTop}px`, 'important');
            };

            const onUp = (ue) => {
                if (syntheticCancel) return;
                if (ue.pointerId !== undefined && ue.pointerId !== pid) return;

                if (moved) {
                    ue.preventDefault();
                    ue.stopImmediatePropagation();
                    suppressClickUntil = Date.now() + 450;
                    cleanup();
                    // 保持 450ms 内拦截随后冒泡的 click，防止拖完松手误开原插件页面
                    window.addEventListener('click', blockTrailingMouseClick, true);
                    setTimeout(() => window.removeEventListener('click', blockTrailingMouseClick, true), 460);

                    const liveItem = this.storage.getDeviceLayout().items[ballId];
                    if (liveItem) {
                        const mode = liveItem.dockMode || 'free';
                        const tuck = Boolean(liveItem.edgeTuck);
                        let finalLeft = lastLeft;
                        const finalTop = clamp(lastTop, 8, Math.max(8, vh - visH - 8));
                        if (mode === 'snap') {
                            const edgeM = tuck ? 2 : 10;
                            finalLeft = lastLeft + visW / 2 < vw / 2 ? edgeM : Math.max(edgeM, vw - visW - edgeM);
                        } else if (tuck) {
                            if (finalLeft <= 28) finalLeft = 2;
                            else if (vw - (finalLeft + visW) <= 28) finalLeft = Math.max(2, vw - visW - 2);
                        }
                        liveItem.customPos = { left: Math.round(finalLeft), top: Math.round(finalTop) };
                        this.storage.save('managed-drag');
                    }

                    // 先固化当前拖放帧再解除 dragging 并交给 CSS 过渡平滑滑向贴边位；同步失焦防止 <button> 留焦阻挡半埋
                    void el.offsetWidth;
                    el.removeAttribute('data-jier-dragging');
                    try { el.blur?.(); } catch {}
                    const afterItem = this.storage.getDeviceLayout().items[ballId];
                    const willTuck = Boolean(afterItem && this._computeTuckSide(ballId, el, afterItem));
                    if (willTuck) {
                        // 贴边后先展示完整外观约 750ms，随后平滑缩进边缘半埋
                        this._wakeTouchActive(el, 750, { dismissOnOutside: false });
                    }
                    this.applyAll();
                    el.style.removeProperty('left');
                    el.style.removeProperty('top');
                    return;
                }

                cleanup();

                // 手机端半埋防误触：首次轻触（位移 <= 5px）只探出全貌，拦截此次打开，等待用户二次轻触
                if (isTuckedSleeping) {
                    ue.preventDefault();
                    ue.stopImmediatePropagation();
                    suppressClickUntil = Date.now() + 450;
                    window.addEventListener('click', blockTrailingMouseClick, true);
                    setTimeout(() => window.removeEventListener('click', blockTrailingMouseClick, true), 460);
                    this._wakeTouchActive(el, 3200, { dismissOnOutside: true });
                    return;
                }

                // 已唤醒状态下的二次轻触（或普通单击）：刷新短暂保持期并彻底放行原插件单击
                if (isTouchGuard && el.hasAttribute('data-jier-tuck-side')) {
                    this._wakeTouchActive(el, 1200, { dismissOnOutside: true });
                }
            };

            window.addEventListener('pointermove', onMove, true);
            window.addEventListener('pointerup', onUp, true);
            window.addEventListener('pointercancel', onUp, true);
            if (isTuckedSleeping) {
                window.addEventListener('mousedown', blockTrailingMouseClick, true);
                window.addEventListener('mouseup', blockTrailingMouseClick, true);
                window.addEventListener('click', blockTrailingMouseClick, true);
                setTimeout(() => {
                    window.removeEventListener('mousedown', blockTrailingMouseClick, true);
                    window.removeEventListener('mouseup', blockTrailingMouseClick, true);
                    window.removeEventListener('click', blockTrailingMouseClick, true);
                }, 460);
            }
        };

        el.addEventListener('pointerdown', onDown, true);
        this.managedDragHandlers.set(el, { ballId, onDown });
    }

    _clearAllManagedDrags() {
        for (const [el, rec] of this.managedDragHandlers.entries()) {
            try { el.removeEventListener('pointerdown', rec.onDown, true); } catch {}
            try {
                el.removeAttribute('data-jier-managed-pos');
                el.removeAttribute('data-jier-tuck-side');
                el.removeAttribute('data-jier-dragging');
                el.style.removeProperty('left');
                el.style.removeProperty('top');
            } catch {}
        }
        this.managedDragHandlers.clear();
    }

    _clearAllShadowStyles() {
        for (const sr of Array.from(this.managedShadowRoots)) {
            try {
                sr.getElementById(SHADOW_STYLE_ID)?.remove();
                if (sr.host?.hasAttribute('data-jier-shadow-host-for')) {
                    sr.host.removeAttribute('data-jier-shadow-host-for');
                }
            } catch {}
        }
        this.managedShadowRoots.clear();
        document.querySelectorAll('[data-jier-shadow-host-for]').forEach((h) => {
            h.removeAttribute('data-jier-shadow-host-for');
        });
    }

    /**
     * 0ms 零闪屏预注入：页面加载最初瞬间注入上次缓存的纯选择器 CSS 规则
     */
    injectPreflightCache() {
        const cachedCss = this.host.readFastCssCache();
        if (!cachedCss) return;
        let styleEl = document.getElementById(PREFLIGHT_STYLE_ID);
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = PREFLIGHT_STYLE_ID;
            styleEl.setAttribute('data-jier-hub-own', 'true');
            (document.head || document.documentElement).appendChild(styleEl);
        }
        styleEl.textContent = cachedCss;
    }

    /**
     * 清除预注入缓存样式（运行时样式表接管后移除重复规则）
     */
    clearPreflight() {
        const el = document.getElementById(PREFLIGHT_STYLE_ID);
        if (el) el.remove();
    }

    /**
     * 计算目标球对应的受控 z-index
     */
    computeZIndex(itemLayout) {
        const base = LAYER_BAND_BASE[itemLayout.layerBand] ?? LAYER_BAND_BASE.low;
        const order = Number(itemLayout.order) || 1;
        return base + clamp(Math.round(order), 1, 450);
    }

    /**
     * 根据悬浮球当前靠近屏幕边缘的位置自动计算最稳的缩放锚点 (transform-origin)
     */
    computeSmartOrigin(el) {
        if (!el || !el.isConnected) return 'center center';
        try {
            const rect = el.getBoundingClientRect();
            if (!rect.width && !rect.height) return 'center center';
            const vw = window.innerWidth;
            const vh = window.innerHeight;
            const edgeThreshold = 72;

            let ox = 'center';
            if (rect.left <= edgeThreshold) ox = 'left';
            else if (vw - rect.right <= edgeThreshold) ox = 'right';

            let oy = 'center';
            if (rect.top <= edgeThreshold) oy = 'top';
            else if (vh - rect.bottom <= edgeThreshold) oy = 'bottom';

            return `${ox} ${oy}`;
        } catch {
            return 'center center';
        }
    }

    /**
     * 测量某在线悬浮球的“未缩放原始尺寸”
     */
    measureRawSize(ballId, el) {
        if (!el || !el.isConnected) return null;
        const layout = this.storage.getItemLayout(ballId);
        const currentScale = Number(layout?.scale) || 1;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        // 考虑闲置缩小态，以实际生效 scale 反推
        const activeScale = layout?.idleShrink ? (Number(layout.idleScale) || 0.65) : currentScale;
        const csScale = parseFloat(window.getComputedStyle(el).scale);
        const effScale = !Number.isNaN(csScale) && csScale > 0.1 ? csScale : activeScale;
        return {
            width: rect.width / effScale,
            height: rect.height / effScale,
        };
    }

    /**
     * 一键统一视觉尺寸：读取各在线桌面球原始尺寸反算独立 scale 倍率（绝不压变形），
     * 并同步把浮动球形态下的吉尔母球自身对齐到一致大小
     */
    unifyDesktopSizes(targetPx) {
        const px = clamp(Number(targetPx) || 44, 24, 96);
        const deviceLayout = this.storage.getDeviceLayout();
        let updated = 0;

        if ((deviceLayout.launcherMode || 'ball') === 'ball') {
            deviceLayout.launcherSize = Math.round(clamp(px, 36, 76));
            updated++;
        }

        for (const [ballId, el] of this.detector.onlineMap.entries()) {
            const item = deviceLayout.items[ballId];
            if (!item || item.placement !== 'desktop') continue;
            const raw = this.measureRawSize(ballId, el);
            if (!raw) continue;
            // 取短边作基准：圆球按直径对齐，长条胶囊按高度对齐，保证比例不变形
            const baseSide = Math.min(raw.width, raw.height);
            if (baseSide < 8) continue;
            const nextScale = Number(clamp(px / baseSide, 0.4, 1.8).toFixed(2));
            item.scale = nextScale;
            updated++;
        }

        this.storage.state.global.unifiedTargetPx = px;
        this.storage.save('unify-size');
        return updated;
    }

    /**
     * 给在线桌面球绑定移动端轻触恢复闲置态（若当前球处于半埋态则交由 _syncManagedDrag 防误触统一调度）
     */
    _bindTouchWakeup(el) {
        if (!el || this.touchRestoreBound.has(el)) return;
        this.touchRestoreBound.add(el);
        el.addEventListener(
            'pointerdown',
            () => {
                if (el.hasAttribute('data-jier-tuck-side')) return;
                this._wakeTouchActive(el, 2200, { dismissOnOutside: false });
            },
            { passive: true },
        );
    }

    /**
     * 防原插件 JS 强抢内联 z-index !important 的轻量守卫
     */
    _syncZGuards(desktopTargets) {
        const keepIds = new Set(desktopTargets.keys());
        for (const [id, obs] of this.zGuardObservers.entries()) {
            if (!keepIds.has(id)) {
                obs.disconnect();
                this.zGuardObservers.delete(id);
            }
        }

        for (const [ballId, { el, zIndex }] of desktopTargets.entries()) {
            if (this.zGuardObservers.has(ballId)) continue;
            let internalMutating = false;
            const obs = new MutationObserver(() => {
                if (internalMutating || !el.isConnected) return;
                const inlineZ = el.style.getPropertyValue('z-index');
                const inlinePri = el.style.getPropertyPriority('z-index');
                if (inlinePri === 'important' && parseInt(inlineZ, 10) !== zIndex) {
                    internalMutating = true;
                    el.style.setProperty('z-index', String(zIndex), 'important');
                    queueMicrotask(() => {
                        internalMutating = false;
                    });
                }
            });
            obs.observe(el, { attributes: true, attributeFilter: ['style'] });
            this.zGuardObservers.set(ballId, obs);
        }
    }

    /**
     * 为桌面独立球同步上层自定义图标覆写节点（不删除原球任何内部子元素，保护角标）
     */
    _syncDesktopIconOverlay(el, profile, shouldOverride) {
        if (!el || !el.isConnected) return;
        let overlay = el.querySelector(':scope > .jier-custom-icon-overlay');

        if (!shouldOverride) {
            el.removeAttribute('data-jier-icon-overridden');
            el.removeAttribute('data-jier-icon-strip-frame');
            if (overlay) overlay.remove();
            return;
        }

        el.setAttribute('data-jier-icon-overridden', 'true');
        if (profile?.icon?.stripFrame) {
            el.setAttribute('data-jier-icon-strip-frame', 'true');
        } else {
            el.removeAttribute('data-jier-icon-strip-frame');
        }
        if (!overlay) {
            overlay = document.createElement('span');
            overlay.className = 'jier-custom-icon-overlay';
            overlay.setAttribute('data-jier-hub-own', 'true');
            el.appendChild(overlay);
        }

        const icon = profile.icon || {};
        const renderKey = `${icon.type || ''}:${icon.value || ''}`;
        if (icon.type === 'emoji') {
            if (overlay.dataset.jierIconKey !== renderKey) {
                overlay.dataset.jierIconKey = renderKey;
                overlay.innerHTML = `<span class="jier-ov-emoji">${icon.value || '⭐'}</span>`;
            }
        } else if (icon.type === 'fa') {
            if (overlay.dataset.jierIconKey !== renderKey) {
                overlay.dataset.jierIconKey = renderKey;
                overlay.innerHTML = `<i class="${icon.value || 'fa-solid fa-star'} jier-ov-fa"></i>`;
            }
        } else if (icon.type === 'url' && icon.value) {
            if (overlay.dataset.jierIconKey !== renderKey) {
                overlay.dataset.jierIconKey = renderKey;
                overlay.innerHTML = `<img class="jier-ov-img" src="${escapeCssUrl(icon.value)}" alt="" draggable="false" />`;
            }
        } else if (icon.type === 'upload' && icon.value) {
            const cached = this.storage.icons.cache.get(icon.value);
            if (cached) {
                if (overlay.dataset.jierIconKey !== renderKey || !overlay.querySelector('img.jier-ov-img')) {
                    overlay.dataset.jierIconKey = renderKey;
                    overlay.innerHTML = `<img class="jier-ov-img" src="${cached}" alt="" draggable="false" />`;
                }
            } else {
                const reqIconId = icon.value;
                this.storage.icons.get(reqIconId).then((dataUrl) => {
                    if (!el.isConnected || !overlay.isConnected) return;
                    const latestIcon = this.storage.state.profiles[profile.id]?.icon;
                    if (!latestIcon || latestIcon.type !== 'upload' || latestIcon.value !== reqIconId) return;
                    if (dataUrl) {
                        overlay.dataset.jierIconKey = renderKey;
                        overlay.innerHTML = `<img class="jier-ov-img" src="${dataUrl}" alt="" draggable="false" />`;
                    } else {
                        // 本地库缺失该图片时自动安全回退原图标，防止悬浮球变成透明空白
                        el.removeAttribute('data-jier-icon-overridden');
                        el.removeAttribute('data-jier-icon-strip-frame');
                        overlay.remove();
                    }
                });
            }
        }
    }

    /**
     * 编译并应用当前设备的全部受控 CSS 规则，同时更新零闪屏预注入缓存
     */
    applyAll() {
        const enabled = this.storage.state.global.enabled;
        let runtimeStyle = document.getElementById(RUNTIME_STYLE_ID);
        if (!runtimeStyle) {
            runtimeStyle = document.createElement('style');
            runtimeStyle.id = RUNTIME_STYLE_ID;
            runtimeStyle.setAttribute('data-jier-hub-own', 'true');
            (document.head || document.documentElement).appendChild(runtimeStyle);
        }

        // 总开关关闭时：无痕清空一切注入样式、Shadow 样式、拖拽接管/解锁、半埋状态与图标覆盖层
        if (!enabled) {
            runtimeStyle.textContent = '';
            this.clearPreflight();
            this._clearAllShadowStyles();
            this._clearAllDragUnlocks();
            this._clearAllManagedDrags();
            this._clearAllTouchWakes();
            this.host.writeFastCssCache('');
            this._syncZGuards(new Map());
            for (const el of this.detector.onlineMap.values()) {
                this._syncDesktopIconOverlay(el, null, false);
            }
            return;
        }

        const deviceLayout = this.storage.getDeviceLayout();
        const reduceGpu = Boolean(this.storage.state.global.reduceHiddenGpu);
        const runtimeChunks = [];
        const preflightChunks = [];
        const desktopTargets = new Map();
        /** @type {Map<ShadowRoot, string[]>} 每个 open ShadowRoot 对应的专属内部样式块 */
        const shadowBuckets = new Map();
        const activeShadowHosts = new Set();

        const pushShadowChunk = (sr, css) => {
            if (!shadowBuckets.has(sr)) shadowBuckets.set(sr, []);
            shadowBuckets.get(sr).push(css);
        };

        for (const [ballId, profile] of Object.entries(this.storage.state.profiles)) {
            const item = deviceLayout.items[ballId];
            if (!item) continue;

            const onlineEl = this.detector.onlineMap.get(ballId);
            const shadowHost = onlineEl ? this.detector.getShadowHost(onlineEl) : null;
            const shadowRoot = shadowHost ? shadowHost.shadowRoot : null;
            const isShadowBall = Boolean(shadowRoot || profile?.fingerprint?.inShadow);

            const attrSel = `[data-jier-ball-id="${CSS.escape(ballId)}"]`;
            const innerSel = profile?.fingerprint?.innerSelector || '';
            const stableSel = profile?.fingerprint?.stableSelector || '';
            const targetSelectors = isShadowBall
                ? (innerSel ? `${attrSel}, ${innerSel}` : attrSel)
                : (stableSel ? `${attrSel}, ${stableSel}` : attrSel);

            if (item.placement === 'dock' || item.placement === 'hidden') {
                const gpuSave = reduceGpu
                    ? `animation-play-state: paused !important; backdrop-filter: none !important; -webkit-backdrop-filter: none !important;`
                    : '';
                const hideRule = `${targetSelectors} { opacity: 0 !important; visibility: hidden !important; pointer-events: none !important; ${gpuSave} }`;

                if (isShadowBall) {
                    // 仅隐藏 Shadow DOM 内部的悬浮球按钮本身，绝不影响展开出来的本体窗口（如小手机机身）！
                    if (shadowRoot) pushShadowChunk(shadowRoot, hideRule);
                    if (shadowHost && shadowHost.getAttribute('data-jier-shadow-host-for') === ballId) {
                        shadowHost.removeAttribute('data-jier-shadow-host-for');
                    }
                } else {
                    runtimeChunks.push(hideRule);
                    if (stableSel) {
                        preflightChunks.push(`${stableSel} { opacity: 0 !important; visibility: hidden !important; pointer-events: none !important; ${gpuSave} }`);
                    }
                }
                if (onlineEl) {
                    this._syncDesktopIconOverlay(onlineEl, profile, false);
                    this._syncDragUnlock(ballId, onlineEl, false);
                    this._syncManagedDrag(ballId, onlineEl, false);
                    this._clearTouchActive(onlineEl, true);
                }
                continue;
            }

            // 桌面独立保留模式
            const zIndex = this.computeZIndex(item);
            const scaleVal = clamp(Number(item.scale) || 1, 0.4, 1.8);
            const origin = this.computeSmartOrigin(onlineEl);
            const isManaged = this.isManagedDock(item);

            // 若开启了吉尔接管模式但尚无坐标，自动采样当前屏幕可视位置作为基准
            if (isManaged && (!item.customPos || typeof item.customPos.left !== 'number' || typeof item.customPos.top !== 'number')) {
                this.applyBallDockConfig(ballId, { dockMode: item.dockMode || 'free', edgeTuck: Boolean(item.edgeTuck), silentSave: true });
            }

            const hasCustomPos = Boolean(item.customPos && typeof item.customPos.left === 'number' && typeof item.customPos.top === 'number');
            const tuckSide = isManaged && onlineEl ? this._computeTuckSide(ballId, onlineEl, item) : null;

            const posCss = hasCustomPos
                ? `left: ${Math.round(item.customPos.left)}px !important; top: ${Math.round(item.customPos.top)}px !important; right: auto !important; bottom: auto !important`
                : '';

            const idleOpacity = item.idleFade ? clamp(Number(item.idleOpacity) || 0.35, 0.1, 1) : 1;
            const idleScale = item.idleShrink ? clamp(Number(item.idleScale) || 0.65, 0.3, 1.5) : scaleVal;
            const needIdleHover = Boolean(item.idleFade || item.idleShrink);
            const needScaleCss = Math.abs(scaleVal - 1) > 0.005 || Boolean(item.idleShrink);

            // 若 Shadow Host 为 display:contents（如柏宝书 #bbs-app-host），宿主本身不产生盒模型，z-index 必须直接作用于内部悬浮球
            let shadowHostIsContents = false;
            if (isShadowBall && shadowHost) {
                try {
                    shadowHostIsContents = window.getComputedStyle(shadowHost).display === 'contents';
                } catch {}
            }

            const baseDecls = [
                !isShadowBall || shadowHostIsContents ? `z-index: ${zIndex} !important` : '',
                needScaleCss ? `scale: ${needIdleHover ? idleScale : scaleVal} !important` : '',
                needScaleCss ? `transform-origin: ${origin} !important` : '',
                item.idleFade ? `opacity: ${idleOpacity} !important` : '',
                isManaged ? `transform: none !important; margin: 0 !important` : '',
                needIdleHover && !isManaged ? `transition: opacity 0.2s ease, scale 0.2s ease !important` : '',
                posCss,
            ]
                .filter(Boolean)
                .join('; ');

            // 高特异性接管/半埋规则（压过第三方插件自带的 #id .cls !important transform 偏移）
            const hiManagedSel = isShadowBall
                ? (innerSel ? `${innerSel}[data-jier-managed-pos="true"]` : `${attrSel}[data-jier-managed-pos="true"]`)
                : (stableSel ? `${stableSel}[data-jier-managed-pos="true"]` : `${attrSel}[data-jier-managed-pos="true"]`);
            const hiManagedRule = isManaged
                ? `${hiManagedSel} { transform: none !important; right: auto !important; bottom: auto !important; margin: 0 !important; ${tuckSide ? '' : 'translate: none !important;'} }`
                : '';

            if (isShadowBall) {
                if (shadowRoot) {
                    pushShadowChunk(shadowRoot, `${targetSelectors} { ${baseDecls}; }`);
                    if (hiManagedRule) pushShadowChunk(shadowRoot, hiManagedRule);
                    if (needIdleHover) {
                        const activeSelectors = [
                            `${attrSel}:hover`,
                            `${attrSel}:focus-within`,
                            `${attrSel}[data-jier-touch-active="true"]`,
                        ].join(', ');
                        pushShadowChunk(shadowRoot, `${activeSelectors} { opacity: 1 !important; scale: ${scaleVal} !important; }`);
                    }
                }
                // 外层宿主（非 display:contents）统一接管 z-index，参与全局 PS 图层层级带排序
                if (shadowHost && !shadowHostIsContents) {
                    shadowHost.setAttribute('data-jier-shadow-host-for', ballId);
                    activeShadowHosts.add(shadowHost);
                    runtimeChunks.push(`[data-jier-shadow-host-for="${CSS.escape(ballId)}"] { z-index: ${zIndex} !important; }`);
                } else if (shadowHost && shadowHost.getAttribute('data-jier-shadow-host-for') === ballId) {
                    shadowHost.removeAttribute('data-jier-shadow-host-for');
                }
            } else {
                runtimeChunks.push(`${targetSelectors} { ${baseDecls}; }`);
                if (hiManagedRule) runtimeChunks.push(hiManagedRule);
                if (stableSel) {
                    preflightChunks.push(`${stableSel} { ${baseDecls}; }`);
                }
                runtimeChunks.push(`[data-jier-z-proxy-for="${CSS.escape(ballId)}"] { z-index: ${zIndex} !important; }`);

                if (needIdleHover) {
                    const activeSelectors = [
                        `${attrSel}:hover`,
                        `${attrSel}:focus-within`,
                        `${attrSel}[data-jier-touch-active="true"]`,
                    ].join(', ');
                    runtimeChunks.push(
                        `${activeSelectors} { opacity: 1 !important; scale: ${scaleVal} !important; }`,
                    );
                }
            }

            if (onlineEl) {
                const guardEl = isShadowBall && shadowHost && !shadowHostIsContents ? shadowHost : onlineEl;
                desktopTargets.set(ballId, { el: guardEl, zIndex });
                if (needIdleHover) this._bindTouchWakeup(onlineEl);
                if (isManaged) {
                    onlineEl.setAttribute('data-jier-managed-pos', 'true');
                    if (tuckSide) {
                        onlineEl.setAttribute('data-jier-tuck-side', tuckSide);
                    } else {
                        onlineEl.removeAttribute('data-jier-tuck-side');
                    }
                    this._syncDragUnlock(ballId, onlineEl, false);
                    this._syncManagedDrag(ballId, onlineEl, true);
                } else {
                    this._syncManagedDrag(ballId, onlineEl, false);
                    this._syncDragUnlock(ballId, onlineEl, hasCustomPos);
                }

                const hasCustomIcon =
                    profile.icon &&
                    profile.icon.type !== 'original' &&
                    Boolean(profile.icon.value) &&
                    !profile.advanced?.preserveOriginalVisual;
                this._syncDesktopIconOverlay(onlineEl, profile, hasCustomIcon);

                // 对开启自定义图标的球叠加高特异性选择器（压过第三方插件自带的 #id .cls !important 规则）
                if (hasCustomIcon) {
                    const hiSel = isShadowBall
                        ? (innerSel ? `${innerSel}[data-jier-icon-overridden="true"]` : `${attrSel}[data-jier-icon-overridden="true"]`)
                        : (stableSel ? `${stableSel}[data-jier-icon-overridden="true"]` : `${attrSel}[data-jier-icon-overridden="true"]`);
                    const hiOverRule = `${hiSel} { color: transparent !important; -webkit-text-fill-color: transparent !important; font-size: 0 !important; text-shadow: none !important; background-image: none !important; }`;
                    const hiStripSel = isShadowBall
                        ? (innerSel ? `${innerSel}[data-jier-icon-strip-frame="true"]` : `${attrSel}[data-jier-icon-strip-frame="true"]`)
                        : (stableSel ? `${stableSel}[data-jier-icon-strip-frame="true"]` : `${attrSel}[data-jier-icon-strip-frame="true"]`);
                    const hiStripRule = profile.icon?.stripFrame
                        ? `${hiStripSel}, ${hiStripSel}:hover, ${hiStripSel}:focus { background: transparent !important; background-color: transparent !important; background-image: none !important; border: none !important; box-shadow: none !important; outline: none !important; }`
                        : '';
                    if (isShadowBall && shadowRoot) {
                        pushShadowChunk(shadowRoot, hiOverRule);
                        if (hiStripRule) pushShadowChunk(shadowRoot, hiStripRule);
                    } else {
                        runtimeChunks.push(hiOverRule);
                        if (hiStripRule) runtimeChunks.push(hiStripRule);
                    }
                }
            }
        }

        // 同步各 open ShadowRoot 内部的专属 <style>（无活跃规则的自动清理，保证无痕释放）
        for (const sr of Array.from(this.managedShadowRoots)) {
            if (!shadowBuckets.has(sr)) {
                try { sr.getElementById(SHADOW_STYLE_ID)?.remove(); } catch {}
                this.managedShadowRoots.delete(sr);
            }
        }
        for (const [sr, chunks] of shadowBuckets.entries()) {
            try {
                // 自愈清理：确保 ShadowRoot 内不存在误标 data-jier-ball-id 的非在线父容器
                sr.querySelectorAll('[data-jier-ball-id]').forEach((node) => {
                    const bid = node.getAttribute('data-jier-ball-id');
                    if (!bid || this.detector.onlineMap.get(bid) !== node) {
                        node.removeAttribute('data-jier-ball-id');
                    }
                });
                let st = sr.getElementById(SHADOW_STYLE_ID);
                if (!st) {
                    st = document.createElement('style');
                    st.id = SHADOW_STYLE_ID;
                    st.setAttribute('data-jier-hub-own', 'true');
                    sr.appendChild(st);
                }
                st.textContent = [...chunks, ICON_OVERLAY_CSS].join('\n');
                this.managedShadowRoots.add(sr);
            } catch (err) {
                console.warn('[吉尔总控中心] 写入 Shadow DOM 样式异常:', err);
            }
        }
        document.querySelectorAll('[data-jier-shadow-host-for]').forEach((h) => {
            if (!activeShadowHosts.has(h)) h.removeAttribute('data-jier-shadow-host-for');
        });

        runtimeChunks.push(ICON_OVERLAY_CSS);
        runtimeStyle.textContent = runtimeChunks.join('\n');
        this.clearPreflight();
        this.host.writeFastCssCache(preflightChunks.join('\n'));
        this._syncZGuards(desktopTargets);
    }

    /**
     * 销毁全部样式与监听器（紧急还原/卸载时调用）
     */
    destroy() {
        this.clearPreflight();
        this._clearAllShadowStyles();
        this._clearAllDragUnlocks();
        this._clearAllManagedDrags();
        this._clearAllTouchWakes();
        const el = document.getElementById(RUNTIME_STYLE_ID);
        if (el) el.remove();
        this.host.writeFastCssCache('');
        this._syncZGuards(new Map());
        for (const target of this.detector.onlineMap.values()) {
            this._syncDesktopIconOverlay(target, null, false);
        }
    }
}
