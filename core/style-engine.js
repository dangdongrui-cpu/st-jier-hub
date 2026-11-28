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
    [data-jier-icon-strip-frame="true"] {
        background: transparent !important;
        background-color: transparent !important;
        background-image: none !important;
        border-color: transparent !important;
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
        /** @type {WeakMap<HTMLElement, Function>} 手机轻触恢复闲置态监听 */
        this.touchRestoreBound = new WeakSet();
        /** @type {Map<HTMLElement, { ballId: string, handler: Function }>} 沿边排布后真实拖拽自动解锁监听 */
        this.dragUnlockHandlers = new Map();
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
     * 给在线桌面球绑定移动端轻触恢复闲置态
     */
    _bindTouchWakeup(el) {
        if (!el || this.touchRestoreBound.has(el)) return;
        this.touchRestoreBound.add(el);
        let releaseTimer = null;
        el.addEventListener(
            'pointerdown',
            () => {
                el.setAttribute('data-jier-touch-active', 'true');
                clearTimeout(releaseTimer);
                releaseTimer = setTimeout(() => {
                    el.removeAttribute('data-jier-touch-active');
                }, 2200);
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
        if (icon.type === 'emoji') {
            overlay.innerHTML = `<span class="jier-ov-emoji">${icon.value || '⭐'}</span>`;
        } else if (icon.type === 'fa') {
            overlay.innerHTML = `<i class="${icon.value || 'fa-solid fa-star'} jier-ov-fa"></i>`;
        } else if (icon.type === 'url' && icon.value) {
            overlay.innerHTML = `<img class="jier-ov-img" src="${escapeCssUrl(icon.value)}" alt="" />`;
        } else if (icon.type === 'upload' && icon.value) {
            const cached = this.storage.icons.cache.get(icon.value);
            if (cached) {
                overlay.innerHTML = `<img class="jier-ov-img" src="${cached}" alt="" />`;
            } else {
                this.storage.icons.get(icon.value).then((dataUrl) => {
                    if (dataUrl && overlay.isConnected) {
                        overlay.innerHTML = `<img class="jier-ov-img" src="${dataUrl}" alt="" />`;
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

        // 总开关关闭时：无痕清空一切注入样式、Shadow 样式、拖拽解锁与图标覆盖层
        if (!enabled) {
            runtimeStyle.textContent = '';
            this.clearPreflight();
            this._clearAllShadowStyles();
            this._clearAllDragUnlocks();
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
                }
                continue;
            }

            // 桌面独立保留模式
            const zIndex = this.computeZIndex(item);
            const scaleVal = clamp(Number(item.scale) || 1, 0.4, 1.8);
            const origin = this.computeSmartOrigin(onlineEl);
            const hasCustomPos = Boolean(item.customPos && typeof item.customPos.left === 'number' && typeof item.customPos.top === 'number');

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
                needIdleHover ? `transition: opacity 0.2s ease, scale 0.2s ease !important` : '',
                posCss,
            ]
                .filter(Boolean)
                .join('; ');

            if (isShadowBall) {
                if (shadowRoot) {
                    pushShadowChunk(shadowRoot, `${targetSelectors} { ${baseDecls}; }`);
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
                this._syncDragUnlock(ballId, onlineEl, hasCustomPos);

                const hasCustomIcon =
                    profile.icon &&
                    profile.icon.type !== 'original' &&
                    Boolean(profile.icon.value) &&
                    !profile.advanced?.preserveOriginalVisual;
                this._syncDesktopIconOverlay(onlineEl, profile, hasCustomIcon);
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
        const el = document.getElementById(RUNTIME_STYLE_ID);
        if (el) el.remove();
        this.host.writeFastCssCache('');
        this._syncZGuards(new Map());
        for (const target of this.detector.onlineMap.values()) {
            this._syncDesktopIconOverlay(target, null, false);
        }
    }
}
