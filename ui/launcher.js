/**
 * 吉尔总控中心 - 多形态桌面总入口外壳 (HubLauncher)
 * 支持三种入口形态（按 PC / 移动端分套记忆）：
 * 1. ball: 浮动母球（默认纯鸟无框透明贴纸「仅鸟一人」，支持自由拖拽、贴边吸附、单击展开轮盘/卡片、右键一键切形态）
 * 2. edge: 屏幕边缘隐形侧滑贴边条（不遮挡剧情文字，支持沿边上下拖移）
 * 3. wand: 零母球纯魔棒模式（隐藏桌面入口，仅通过左下角魔棒菜单或 /jierhub 唤出）
 */

function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
}

/**
 * 吉尔母球三层级带基线（与 StyleEngine LAYER_BAND_BASE 完全对齐，支持与同带桌面球自由互换前后层级）：
 * - low: 40 + (1..450) -> 41..490（低于酒馆设置抽屉 3000+，打开设置自动让路）
 * - mid: 4500 + (1..450) -> 4501..4950（高于常规抽屉，低于系统弹窗 9000+）
 * - top: 2147483000 + (1..450) -> 2147483001..2147483450（最高置顶，但仍低于自身轮盘 2147483610 与控制台 2147483647）
 */
export const LAUNCHER_LAYER_Z = {
    low: 40,
    mid: 4500,
    top: 2147483000,
};

export function computeLauncherZIndex(devLayout) {
    const band = devLayout?.launcherLayerBand || 'top';
    const base = LAUNCHER_LAYER_Z[band] ?? LAUNCHER_LAYER_Z.top;
    const rawOrder = Number(devLayout?.launcherOrder);
    const order = Number.isFinite(rawOrder) && rawOrder > 0 ? clamp(Math.round(rawOrder), 1, 450) : 450;
    return base + order;
}

export class HubLauncher {
    constructor({ host, storage, detector, onTogglePanel, onToggleQuickMenu, onCycleQuickMode }) {
        this.host = host;
        this.storage = storage;
        this.detector = detector;
        this.onToggleQuickMenu = onToggleQuickMenu || onTogglePanel;
        this.onCycleQuickMode = onCycleQuickMode;
        this.iconUrl = host.resolveAssetUrl('assets/jier-icon.png');

        this.root = null;
        this.ballBtn = null;
        this.edgeTab = null;
        this.ballImgEl = null;
        this.edgeImgEl = null;
        this.badgeEl = null;
        this.newDotEl = null;
        this._dragging = false;
        this._wheelMorphed = false;
        this._touchTimer = null;
        this._touchOutsideHandler = null;
    }

    /**
     * 统一唤醒母球（解除闲置态与贴边半埋态；支持点击外部自动收回与超时收回）
     */
    _wakeTouchActive(el, durationMs = 3200, { dismissOnOutside = true } = {}) {
        if (!el || !el.isConnected) return;
        this._clearTouchActive(el, false);
        el.setAttribute('data-jier-touch-active', 'true');
        if (dismissOnOutside) {
            this._touchOutsideHandler = (ev) => {
                const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
                if (path.includes(el) || ev.target === el || el.contains(ev.target)) return;
                this._clearTouchActive(el, true);
            };
            document.addEventListener('pointerdown', this._touchOutsideHandler, true);
        }
        this._touchTimer = setTimeout(() => {
            this._clearTouchActive(el, true);
        }, durationMs);
    }

    _clearTouchActive(el = this.ballBtn, removeAttr = true) {
        if (this._touchTimer) {
            clearTimeout(this._touchTimer);
            this._touchTimer = null;
        }
        if (this._touchOutsideHandler) {
            try { document.removeEventListener('pointerdown', this._touchOutsideHandler, true); } catch {}
            this._touchOutsideHandler = null;
        }
        if (removeAttr && el) {
            try { el.removeAttribute('data-jier-touch-active'); } catch {}
        }
    }

    /**
     * 统一配置吉尔母球的停靠模式与贴边半埋（与普通悬浮球完全一视同仁）
     */
    applyDockConfig({ dockMode = undefined, edgeTuck = undefined, silentSave = false } = {}) {
        const devLayout = this.storage.getDeviceLayout();
        let nextMode = dockMode !== undefined ? dockMode : devLayout.launcherDockMode || 'native';
        let nextTuck = edgeTuck !== undefined ? Boolean(edgeTuck) : Boolean(devLayout.launcherEdgeTuck);

        // 防呆联动：在默认态直接勾选贴边半埋时，自动切为强制自动贴边立即贴边并半埋
        if (edgeTuck === true && dockMode === undefined && nextMode === 'native') {
            nextMode = 'snap';
        }
        if (dockMode === 'native') {
            nextTuck = false;
        }

        devLayout.launcherDockMode = nextMode;
        devLayout.launcherEdgeTuck = nextTuck;

        const vw = window.innerWidth || 1280;
        const size = clamp(Number(devLayout.launcherSize) || 54, 36, 76);
        const pos = devLayout.launcherPos || { side: 'right', topPercent: 72, xPercent: null, x: null, y: null };

        if (nextMode === 'snap') {
            let side = pos.side;
            if (side !== 'left' && side !== 'right') {
                const xp = typeof pos.xPercent === 'number' ? pos.xPercent : 90;
                side = xp < 50 ? 'left' : 'right';
            }
            devLayout.launcherPos = { ...pos, side, xPercent: null, x: null, y: null };
        } else if (nextMode === 'free' && !nextTuck && (pos.side === 'left' || pos.side === 'right')) {
            // 切为纯自由停放且不半埋时，保留当前视口位置坐标不再强吸附
            const curLeft = pos.side === 'left' ? 14 : Math.max(14, vw - size - 14);
            const xp = Number(clamp(((curLeft + size / 2) / Math.max(1, vw)) * 100, 4, 96).toFixed(1));
            devLayout.launcherPos = { ...pos, side: 'free', xPercent: xp, x: null, y: null };
        }

        if (this.ballBtn) {
            if (nextTuck) {
                this._wakeTouchActive(this.ballBtn, 750, { dismissOnOutside: false });
            } else {
                this._clearTouchActive(this.ballBtn, true);
            }
        }

        if (!silentSave) this.storage.save('launcher-dock-config');
        this.render();
    }

    /**
     * 解析当前生效的吉尔母球图标地址（支持默认小鸡 / 本地上传 IconVault / 外链 URL）
     */
    resolveCurrentIconUrl() {
        const ic = this.storage.state.global?.launcherIcon;
        if (ic && ic.type === 'url' && ic.value && ic.value.trim()) {
            return { url: ic.value.trim(), isCustom: true, asyncId: null };
        }
        if (ic && ic.type === 'upload' && ic.value) {
            const cached = this.storage.icons.cache.get(ic.value);
            if (cached) return { url: cached, isCustom: true, asyncId: null };
            return { url: this.iconUrl, isCustom: true, asyncId: ic.value };
        }
        return { url: this.iconUrl, isCustom: false, asyncId: null };
    }

    mount() {
        if (this.root && this.root.isConnected) return;

        const root = document.createElement('div');
        root.id = 'jier-hub-launcher-root';
        root.setAttribute('data-jier-hub-own', 'true');

        // 1. 浮动母球形态（默认纯鸟透明贴纸，设置可切圆框徽章）
        const ballBtn = document.createElement('button');
        ballBtn.type = 'button';
        ballBtn.id = 'jier-hub-mother-ball';
        ballBtn.className = 'jier-mother-ball';
        ballBtn.setAttribute('data-jier-hub-own', 'true');
        ballBtn.title = '吉尔总控中心（单击展开快捷轮盘，右键切换形态，按住拖拽）';
        ballBtn.innerHTML = `
            <span class="jier-mother-ball-ring">
                <img class="jier-mother-ball-img" src="${this.iconUrl}" alt="吉尔总控中心" draggable="false" />
            </span>
            <span class="jier-mother-badge" style="display:none;">0</span>
            <span class="jier-mother-new-dot" style="display:none;" title="发现新悬浮球"></span>
        `;

        // 2. 边缘隐形贴边条形态
        const edgeTab = document.createElement('button');
        edgeTab.type = 'button';
        edgeTab.id = 'jier-hub-edge-tab';
        edgeTab.className = 'jier-edge-tab';
        edgeTab.setAttribute('data-jier-hub-own', 'true');
        edgeTab.title = '吉尔总控中心（单击展开快捷菜单，右键切形态，可上下拖动）';
        edgeTab.innerHTML = `
            <span class="jier-edge-pill"></span>
            <img class="jier-edge-mini-icon" src="${this.iconUrl}" alt="" draggable="false" />
        `;

        root.appendChild(ballBtn);
        root.appendChild(edgeTab);
        document.body.appendChild(root);

        this.root = root;
        this.ballBtn = ballBtn;
        this.edgeTab = edgeTab;
        this.ballImgEl = ballBtn.querySelector('.jier-mother-ball-img');
        this.edgeImgEl = edgeTab.querySelector('.jier-edge-mini-icon');
        this.badgeEl = ballBtn.querySelector('.jier-mother-badge');
        this.newDotEl = ballBtn.querySelector('.jier-mother-new-dot');

        // 自定义外链图加载失败时自动无感回退默认小鸡图，杜绝裂图
        const fallbackImg = (ev) => {
            const img = ev.currentTarget;
            if (img && img.src !== this.iconUrl) {
                img.src = this.iconUrl;
                img.classList.remove('is-custom');
            }
        };
        this.ballImgEl?.addEventListener('error', fallbackImg);
        this.edgeImgEl?.addEventListener('error', fallbackImg);

        this._bindDragAndClick(ballBtn, 'ball');
        this._bindDragAndClick(edgeTab, 'edge');
        this.render();
    }

    /**
     * 获取当前激活入口在视口中的锚点矩形，供轮盘/快捷卡片就近定位
     */
    getAnchorRect() {
        const devLayout = this.storage.getDeviceLayout();
        const mode = devLayout.launcherMode || 'ball';
        if (mode === 'ball' && this.ballBtn && this.ballBtn.style.display !== 'none') {
            return this.ballBtn.getBoundingClientRect();
        }
        if (mode === 'edge' && this.edgeTab && this.edgeTab.style.display !== 'none') {
            return this.edgeTab.getBoundingClientRect();
        }
        return null;
    }

    /**
     * 当轮盘展开时平滑隐去母球贴纸（表格式展开时保持母球可见作为锚点）
     */
    setWheelMorphed(hidden) {
        this._wheelMorphed = Boolean(hidden);
        if (this.ballBtn) {
            this.ballBtn.classList.toggle('jier-wheel-morphed', this._wheelMorphed);
        }
    }

    _bindDragAndClick(el, kind) {
        let startX = 0;
        let startY = 0;
        let startLeft = 0;
        let startTop = 0;
        let moved = false;
        let activePointerId = null;
        let wasTuckedSleeping = false;
        let isTouchGuard = false;

        const detachWin = () => {
            window.removeEventListener('pointermove', onPointerMove, true);
            window.removeEventListener('pointerup', onPointerUp, true);
            window.removeEventListener('pointercancel', onPointerUp, true);
        };

        const onPointerDown = (e) => {
            if (e.button !== 0 && e.pointerType === 'mouse') return;
            isTouchGuard = e.pointerType === 'touch' || e.pointerType === 'pen' || this.storage.currentDevice === 'mobile';
            wasTuckedSleeping =
                kind === 'ball' &&
                isTouchGuard &&
                el.hasAttribute('data-jier-tuck-side') &&
                !el.hasAttribute('data-jier-touch-active');

            // 非半埋沉睡态下，轻触立刻刷新闲置半透明/缩小唤醒态
            if (!wasTuckedSleeping) {
                this._wakeTouchActive(el, 2200, { dismissOnOutside: false });
            }

            activePointerId = e.pointerId;
            try { el.setPointerCapture?.(e.pointerId); } catch {}
            startX = e.clientX;
            startY = e.clientY;
            // 读取未受 hover 旋转/放大干扰的布局基准坐标，避免贴边起手拖拽偏移
            startLeft = el.offsetLeft;
            startTop = el.offsetTop;
            moved = false;
            this._dragging = false;
            el.classList.add('jier-is-dragging');
            window.addEventListener('pointermove', onPointerMove, true);
            window.addEventListener('pointerup', onPointerUp, true);
            window.addEventListener('pointercancel', onPointerUp, true);
        };

        const onPointerMove = (e) => {
            if (activePointerId !== e.pointerId) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            if (!moved && Math.hypot(dx, dy) > 6) {
                moved = true;
                this._dragging = true;
            }
            if (!moved) return;

            const vw = window.innerWidth;
            const vh = window.innerHeight;
            const elW = el.offsetWidth || 54;
            const elH = el.offsetHeight || 54;

            if (kind === 'edge') {
                const nextTop = clamp(startTop + dy, 48, Math.max(60, vh - elH - 48));
                el.style.top = `${Math.round(nextTop)}px`;
                if (e.clientX < vw * 0.35) {
                    el.classList.add('jier-side-left');
                    el.classList.remove('jier-side-right');
                } else if (e.clientX > vw * 0.65) {
                    el.classList.add('jier-side-right');
                    el.classList.remove('jier-side-left');
                }
            } else {
                const nextLeft = clamp(startLeft + dx, 2, Math.max(2, vw - elW - 2));
                const nextTop = clamp(startTop + dy, 6, Math.max(6, vh - elH - 6));
                el.style.left = `${Math.round(nextLeft)}px`;
                el.style.top = `${Math.round(nextTop)}px`;
                el.style.right = 'auto';
                el.style.bottom = 'auto';
            }
        };

        const onPointerUp = (e) => {
            if (activePointerId !== e.pointerId) return;
            activePointerId = null;
            detachWin();
            try { el.releasePointerCapture?.(e.pointerId); } catch {}
            el.classList.remove('jier-is-dragging');

            if (e.type === 'pointercancel') {
                this._dragging = false;
                this.render();
                return;
            }

            if (!moved) {
                if (e.pointerType === 'touch') {
                    try { e.preventDefault(); } catch {}
                }
                // 手机端贴边半埋防误触：首次轻触只平滑探出全貌不展开轮盘，3.2秒内二次轻触才展开
                if (wasTuckedSleeping) {
                    this._wakeTouchActive(el, 3200, { dismissOnOutside: true });
                    return;
                }
                if (kind === 'ball' && isTouchGuard && el.hasAttribute('data-jier-tuck-side')) {
                    this._wakeTouchActive(el, 1200, { dismissOnOutside: true });
                }
                this.onToggleQuickMenu?.();
                return;
            }

            const vw = window.innerWidth;
            const vh = window.innerHeight;
            const rect = el.getBoundingClientRect();
            const centerX = rect.left + rect.width / 2;
            const topPercent = clamp(((rect.top + rect.height / 2) / Math.max(1, vh)) * 100, 8, 92);
            const devLayout = this.storage.getDeviceLayout();
            const dockMode = devLayout.launcherDockMode || 'native';
            const edgeTuck = Boolean(devLayout.launcherEdgeTuck);

            let side;
            let xPercent = null;
            if (kind === 'edge') {
                side = centerX < vw / 2 ? 'left' : 'right';
            } else if (dockMode === 'snap') {
                // 强制自动贴边模式：松手一律平滑吸到较近的左/右边缘
                side = centerX < vw / 2 ? 'left' : 'right';
            } else if (dockMode === 'free') {
                // 自由停放模式：仅当同时开启了贴边半埋且拖到距屏边 <=28px 时贴齐边缘并半埋，否则彻底自由停放
                if (edgeTuck && rect.left <= 28) {
                    side = 'left';
                } else if (edgeTuck && vw - rect.right <= 28) {
                    side = 'right';
                } else {
                    side = 'free';
                    xPercent = Number(clamp((centerX / Math.max(1, vw)) * 100, 4, 96).toFixed(1));
                }
            } else {
                // 默认近边吸附模式（保持原手感）：距边缘 <=48px 吸附，停中间自由保留
                if (rect.left <= 48) {
                    side = 'left';
                } else if (vw - rect.right <= 48) {
                    side = 'right';
                } else {
                    side = 'free';
                    xPercent = Number(clamp((centerX / Math.max(1, vw)) * 100, 4, 96).toFixed(1));
                }
            }

            devLayout.launcherPos = {
                side,
                topPercent: Number(topPercent.toFixed(1)),
                xPercent,
                x: null,
                y: null,
            };
            this.storage.save('launcher-moved');
            try { el.blur?.(); } catch {}
            // 贴边后若开启了半埋，先展露 750ms 完成贴边滑行，随后自动缩入半埋
            if (kind === 'ball' && edgeTuck && (side === 'left' || side === 'right')) {
                this._wakeTouchActive(el, 750, { dismissOnOutside: false });
            }
            this.render();
            setTimeout(() => {
                this._dragging = false;
            }, 60);
        };

        el.addEventListener('pointerdown', onPointerDown);

        // 右键母球 / 贴边条：一键循环切换快捷形态（小轮盘 ↔ 大轮盘 ↔ 表格式）
        el.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.onCycleQuickMode?.();
        });
    }

    /**
     * 渲染/同步总入口形态、皮肤、纯鸟无框样式、尺寸、位置与角标
     */
    render() {
        if (!this.root) return;
        const g = this.storage.state.global;
        const enabled = g.enabled;
        const theme = g.theme || 'fairy';
        const frameless = g.chickFrameless !== false;
        const showBadge = Boolean(g.showChickBadge);

        this.root.setAttribute('data-jier-theme', theme);

        const devLayout = this.storage.getDeviceLayout();
        const mode = devLayout.launcherMode || 'ball';
        const pos = devLayout.launcherPos || { side: 'right', topPercent: 72 };
        const size = clamp(Number(devLayout.launcherSize) || 54, 36, 76);
        const opacity = clamp(Number(devLayout.launcherOpacity) ?? 0.96, 0.25, 1);
        const idleFade = Boolean(devLayout.launcherEdgeIdleFade);
        const idleOpacity = clamp(Number(devLayout.launcherIdleOpacity) || 0.65, 0.15, 0.95);
        const idleShrink = Boolean(devLayout.launcherIdleShrink);
        const idleScale = clamp(Number(devLayout.launcherIdleScale) || 0.72, 0.45, 0.95);
        const zVal = computeLauncherZIndex(devLayout);

        // 同步母球与贴边条自定义图标（若本地图标尚未命中内存缓存则异步补帧）
        const resolvedIcon = this.resolveCurrentIconUrl();
        const applyIconEl = (imgEl, url, isCustom) => {
            if (!imgEl) return;
            if (imgEl.getAttribute('src') !== url) imgEl.setAttribute('src', url);
            imgEl.classList.toggle('is-custom', Boolean(isCustom));
        };
        applyIconEl(this.ballImgEl, resolvedIcon.url, resolvedIcon.isCustom);
        applyIconEl(this.edgeImgEl, resolvedIcon.url, resolvedIcon.isCustom);
        if (resolvedIcon.asyncId) {
            const targetId = resolvedIcon.asyncId;
            this.storage.icons.get(targetId).then((dataUrl) => {
                const cur = this.storage.state.global?.launcherIcon;
                if (dataUrl && cur?.type === 'upload' && cur.value === targetId) {
                    applyIconEl(this.ballImgEl, dataUrl, true);
                    applyIconEl(this.edgeImgEl, dataUrl, true);
                }
            });
        }

        // 统计当前在线收纳球数与新发现未读标记
        let dockedCount = 0;
        let hasNew = false;
        for (const ballId of this.detector.onlineMap.keys()) {
            const item = devLayout.items[ballId];
            const prof = this.storage.state.profiles[ballId];
            if (item?.placement === 'dock') dockedCount++;
            if (prof?.isNew) hasNew = true;
        }

        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const side = pos.side === 'left' ? 'left' : pos.side === 'free' ? 'free' : 'right';
        const topPx = clamp(Math.round((vh * (pos.topPercent ?? 72)) / 100 - size / 2), 16, Math.max(16, vh - size - 16));
        const origin = side === 'left' ? 'left center' : side === 'right' ? 'right center' : 'center center';

        // 形态 1：浮动母球
        if (mode === 'ball') {
            const edgeTuck = Boolean(devLayout.launcherEdgeTuck);
            let tuckSide = null;
            let leftPx = null;
            if (side === 'free' && typeof pos.xPercent === 'number') {
                leftPx = clamp(Math.round((vw * pos.xPercent) / 100 - size / 2), 6, Math.max(6, vw - size - 6));
                if (edgeTuck) {
                    if (leftPx <= 28) tuckSide = 'left';
                    else if (vw - (leftPx + size) <= 28) tuckSide = 'right';
                }
            } else if (side === 'left') {
                tuckSide = edgeTuck ? 'left' : null;
            } else {
                tuckSide = edgeTuck ? 'right' : null;
            }

            const edgeGap = tuckSide ? 2 : 14;
            this.ballBtn.style.display = 'flex';
            this.ballBtn.style.width = `${size}px`;
            this.ballBtn.style.height = `${size}px`;
            this.ballBtn.style.top = `${topPx}px`;
            this.ballBtn.style.setProperty('--jier-launcher-z', String(zVal));
            this.ballBtn.style.setProperty('--jier-launcher-opacity', String(opacity));
            this.ballBtn.style.setProperty('--jier-launcher-idle-opacity', String(Math.min(opacity, idleOpacity)));
            this.ballBtn.style.setProperty('--jier-launcher-idle-scale', String(idleScale));
            this.ballBtn.style.setProperty('--jier-launcher-origin', origin);
            if (side === 'free' && leftPx !== null && !tuckSide) {
                this.ballBtn.style.left = `${leftPx}px`;
                this.ballBtn.style.right = 'auto';
            } else if (tuckSide === 'left' || side === 'left') {
                this.ballBtn.style.left = `${edgeGap}px`;
                this.ballBtn.style.right = 'auto';
            } else {
                this.ballBtn.style.left = `${Math.max(edgeGap, vw - size - edgeGap)}px`;
                this.ballBtn.style.right = 'auto';
            }
            if (tuckSide && enabled) {
                this.ballBtn.setAttribute('data-jier-tuck-side', tuckSide);
            } else {
                this.ballBtn.removeAttribute('data-jier-tuck-side');
            }
            this.ballBtn.classList.toggle('jier-frameless', frameless);
            this.ballBtn.classList.toggle('jier-launcher-paused', !enabled);
            this.ballBtn.classList.toggle('jier-idle-soft', idleFade);
            this.ballBtn.classList.toggle('jier-idle-shrink', idleShrink);
            this.ballBtn.classList.toggle('jier-wheel-morphed', this._wheelMorphed);
        } else {
            this.ballBtn.style.display = 'none';
            this.ballBtn.removeAttribute('data-jier-tuck-side');
        }

        // 形态 2：边缘隐形贴边条
        if (mode === 'edge') {
            this.edgeTab.style.display = 'flex';
            this.edgeTab.style.top = `${clamp(topPx, 48, Math.max(60, vh - 110))}px`;
            this.edgeTab.style.setProperty('--jier-launcher-z', String(zVal));
            this.edgeTab.style.setProperty('--jier-launcher-opacity', String(opacity));
            this.edgeTab.style.setProperty('--jier-launcher-idle-opacity', String(Math.min(opacity, idleOpacity)));
            this.edgeTab.classList.toggle('jier-side-left', side === 'left');
            this.edgeTab.classList.toggle('jier-side-right', side !== 'left');
            this.edgeTab.classList.toggle('jier-idle-soft', idleFade);
            this.edgeTab.classList.toggle('jier-launcher-paused', !enabled);
        } else {
            this.edgeTab.style.display = 'none';
        }

        if (this.badgeEl) {
            if (showBadge && dockedCount > 0) {
                this.badgeEl.style.display = 'inline-flex';
                this.badgeEl.textContent = dockedCount > 99 ? '99+' : String(dockedCount);
            } else {
                this.badgeEl.style.display = 'none';
            }
        }
        if (this.newDotEl) {
            this.newDotEl.style.display = hasNew && showBadge ? 'block' : 'none';
        }
    }

    destroy() {
        this._clearTouchActive(this.ballBtn, true);
        if (this.root) {
            this.root.remove();
            this.root = null;
        }
    }
}
