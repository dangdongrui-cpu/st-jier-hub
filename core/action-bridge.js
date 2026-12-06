/**
 * 吉尔总控中心 - 事件代理桥、层级突破提权与扩展页直达 (ActionBridge)
 * 职责：
 * - 多模式代理点击原悬浮球（auto / click / pointer / child / reparent）
 * - 右键菜单事件透传
 * - 层级突破（Portal 节点提权到 document.body，关闭或停用时无痕归还原锚点）
 * - 物理搬迁模式（reparent）临时借用与归还
 * - 一键定位展开酒馆扩展设置抽屉
 */

export class ActionBridge {
    constructor({ host, storage, detector }) {
        this.host = host;
        this.storage = storage;
        this.detector = detector;

        /** @type {Map<string, { mode: 'portal' | 'zproxy', anchor?: Comment, el: HTMLElement, wrapper?: HTMLElement, prevStyleAttr: string | null }>} 层级突破记录 */
        this.elevatedRecords = new Map();
        /** @type {Map<string, { anchor: Comment, el: HTMLElement, prevStyleAttr: string | null }>} 物理搬迁借用记录 */
        this.reparentedRecords = new Map();
    }

    /**
     * 查找悬浮球内部最可能绑定点击事件的子按钮
     */
    _findClickableChild(el) {
        if (!el) return el;
        const inner = el.querySelector('button, a, [role="button"], .fa, i[class*="fa-"], svg, img');
        return inner || el;
    }

    /**
     * 模拟派发指定模式的点击事件，唤醒原悬浮球对应的插件页面
     */
    async triggerBall(ballId, { overrideMode = null } = {}) {
        const el = this.detector.onlineMap.get(ballId);
        const profile = this.storage.state.profiles[ballId];
        if (!el || !el.isConnected) {
            this.host.notify('该插件当前未运行或悬浮球未加载', 'warning');
            return false;
        }

        const mode = overrideMode || profile?.advanced?.triggerMode || 'auto';
        if (mode === 'reparent') {
            this.host.notify('该球已设为“物理搬迁模式”，请在聚合面板中直接点击真实按钮', 'info');
            return false;
        }

        const target = mode === 'child' ? this._findClickableChild(el) : el;
        const rect = target.getBoundingClientRect();
        const cx = rect.width > 0 ? Math.round(rect.left + rect.width / 2) : Math.round(window.innerWidth / 2);
        const cy = rect.height > 0 ? Math.round(rect.top + rect.height / 2) : Math.round(window.innerHeight / 2);

        const prevPe = el.style.getPropertyValue('pointer-events');
        const prevPePri = el.style.getPropertyPriority('pointer-events');
        el.style.setProperty('pointer-events', 'auto', 'important');

        const commonMouse = {
            bubbles: true,
            cancelable: true,
            composed: true,
            view: window,
            // 按 W3C UI Events 规范，真实鼠标单击的 mousedown/mouseup/click 均携带 detail: 1；
            // 防止默认 detail: 0 被第三方插件误判为键盘 Enter/Space 无障碍触发（如 pointerup 打开 + click(detail===0) 二次切换造成刚开即关）
            detail: 1,
            button: 0,
            buttons: 1,
            clientX: cx,
            clientY: cy,
        };
        // 使用独立合成 pointerId（避开真实鼠标的 pointerId:1），防止 20ms 窗口内用户手抖触发误判拖拽；PointerEvent.detail 规范值为 0
        const commonPointer = {
            ...commonMouse,
            detail: 0,
            pointerId: 999,
            pointerType: 'mouse',
            isPrimary: true,
        };

        // 临时屏蔽合成事件触发 setPointerCapture/releasePointerCapture 导致的 NotFoundError（兼容各类带指针捕获的拖拽悬浮球）
        const hadOwnCapture = Object.prototype.hasOwnProperty.call(target, 'setPointerCapture');
        const origCapture = target.setPointerCapture;
        const hadOwnRelease = Object.prototype.hasOwnProperty.call(target, 'releasePointerCapture');
        const origRelease = target.releasePointerCapture;
        try {
            target.setPointerCapture = () => {};
            target.releasePointerCapture = () => {};
        } catch {}

        try {
            if (mode === 'click') {
                target.dispatchEvent(new MouseEvent('click', { ...commonMouse, buttons: 0 }));
            } else if (mode === 'pointer') {
                if (typeof PointerEvent !== 'undefined') {
                    target.dispatchEvent(new PointerEvent('pointerdown', commonPointer));
                }
                target.dispatchEvent(new MouseEvent('mousedown', commonMouse));
                await new Promise((r) => setTimeout(r, 20));
                if (typeof PointerEvent !== 'undefined') {
                    target.dispatchEvent(new PointerEvent('pointerup', { ...commonPointer, buttons: 0 }));
                }
                target.dispatchEvent(new MouseEvent('mouseup', { ...commonMouse, buttons: 0 }));
            } else {
                // auto / child：完整模拟同坐标按下 -> 短延时 -> 抬起 -> click，通吃拖拽防误触与标准监听
                if (typeof PointerEvent !== 'undefined') {
                    target.dispatchEvent(new PointerEvent('pointerdown', commonPointer));
                }
                target.dispatchEvent(new MouseEvent('mousedown', commonMouse));
                await new Promise((r) => setTimeout(r, 20));
                if (typeof PointerEvent !== 'undefined') {
                    target.dispatchEvent(new PointerEvent('pointerup', { ...commonPointer, buttons: 0 }));
                }
                target.dispatchEvent(new MouseEvent('mouseup', { ...commonMouse, buttons: 0 }));
                target.dispatchEvent(new MouseEvent('click', { ...commonMouse, buttons: 0 }));
            }
            return true;
        } catch (err) {
            console.warn('[吉尔总控中心] 代理触发点击失败:', err);
            return false;
        } finally {
            try {
                if (hadOwnCapture) target.setPointerCapture = origCapture;
                else delete target.setPointerCapture;
                if (hadOwnRelease) target.releasePointerCapture = origRelease;
                else delete target.releasePointerCapture;
            } catch {}
            setTimeout(() => {
                if (prevPe) {
                    el.style.setProperty('pointer-events', prevPe, prevPePri);
                } else {
                    el.style.removeProperty('pointer-events');
                }
            }, 60);
        }
    }

    /**
     * 透传右键菜单事件（用于支持右键设置的悬浮球）
     */
    triggerContextMenu(ballId) {
        const el = this.detector.onlineMap.get(ballId);
        if (!el || !el.isConnected) return false;
        const rect = el.getBoundingClientRect();
        const cx = rect.width > 0 ? Math.round(rect.left + rect.width / 2) : Math.round(window.innerWidth / 2);
        const cy = rect.height > 0 ? Math.round(rect.top + rect.height / 2) : Math.round(window.innerHeight / 2);
        el.dispatchEvent(
            new MouseEvent('contextmenu', {
                bubbles: true,
                cancelable: true,
                composed: true,
                view: window,
                button: 2,
                clientX: cx,
                clientY: cy,
            }),
        );
        return true;
    }

    /**
     * 打开对应插件在酒馆“扩展”抽屉中的设置页
     */
    openPluginSettingsPage(ballId) {
        const profile = this.storage.state.profiles[ballId];
        if (!profile) return false;
        const cleanName = String(profile.name || '').replace(/^(?:打开|开启|展开|显示\/隐藏|切换)\s*/u, '').trim();
        const idStem = String(profile.fingerprint?.id || '')
            .replace(/[-_]+(?:fab|ball|btn|button|float|floating|toggle|orb)$/i, '')
            .trim();
        const keywords = [
            ...(profile.advanced?.drawerKeywords || []),
            profile.name,
            cleanName,
            profile.fingerprint?.id,
            idStem,
        ].filter((k) => k && k.length >= 2);

        const ok = this.host.openExtensionDrawer(keywords);
        if (!ok) {
            this.host.notify(`未在扩展抽屉中匹配到“${profile.name}”的设置折叠栏`, 'info');
        }
        return ok;
    }

    /**
     * 找到锁死目标球层叠上下文的顶层插件专属容器（挂在 body 下的非酒馆公共容器）
     */
    _findPluginOwnTrappingWrapper(el) {
        const sharedIds = new Set(['sheld', 'movingDivs', 'form_sheld', 'top-bar', 'chat', 'top-settings-holder']);
        let cur = el.parentElement;
        while (cur && cur !== document.body && cur !== document.documentElement) {
            if (cur.parentElement === document.body || cur.parentElement === document.documentElement) {
                if (cur.id && sharedIds.has(cur.id)) return null;
                return cur;
            }
            cur = cur.parentElement;
        }
        return null;
    }

    /**
     * 同步所有受管球的“层级突破”状态：
     * - 若被第三方插件专属外壳锁死：使用无侵入“外壳 Z 代理”（不剥离 DOM，100% 保留父级作用域 CSS 与变量，绝不消失！）
     * - 若被酒馆公共容器（如 #sheld）锁死：提权至 document.body，且提权前自动快照计算样式防止样式丢失；取消时无痕归还
     */
    syncAllElevations() {
        const enabled = this.storage.state.global.enabled;
        const deviceLayout = this.storage.getDeviceLayout();

        // 1. 先归还不再需要提权、切为自由/收纳/隐藏或已停用的球
        for (const [ballId, rec] of Array.from(this.elevatedRecords.entries())) {
            const prof = this.storage.state.profiles[ballId];
            const item = deviceLayout.items[ballId];
            if (rec.mode === 'portal' && rec.anchor && !rec.anchor.isConnected) {
                try {
                    rec.el.removeAttribute('data-jier-elevated');
                    rec.el.remove();
                } catch {}
                this.elevatedRecords.delete(ballId);
                this.detector.onlineMap.delete(ballId);
                continue;
            }
            const shouldKeep =
                enabled &&
                prof?.advanced?.elevateLayer &&
                item?.placement === 'desktop' &&
                rec.el.isConnected;

            if (!shouldKeep) {
                this.restoreElevation(ballId);
            }
        }

        if (!enabled) return;

        // 2. 为开启层级突破且留在桌面的在线球执行突破
        for (const [ballId, el] of this.detector.onlineMap.entries()) {
            const prof = this.storage.state.profiles[ballId];
            const item = deviceLayout.items[ballId];
            if (!prof?.advanced?.elevateLayer || item?.placement !== 'desktop') continue;
            if (this.elevatedRecords.has(ballId)) continue;
            if (!el.parentElement || el.parentElement === document.body || el.parentElement === document.documentElement) continue;

            // Shadow DOM 内的球已由 StyleEngine 直接在宿主控 z-index，无需拆出 Shadow DOM
            if (this.detector.getShadowHost(el)) continue;

            // 方案 A（首选无损）：属于第三方插件自带的独立外壳容器，直接给壳子挂 Z 代理，不搬 DOM！
            const ownWrapper = this._findPluginOwnTrappingWrapper(el);
            if (ownWrapper) {
                ownWrapper.setAttribute('data-jier-z-proxy-for', ballId);
                el.setAttribute('data-jier-elevated', 'zproxy');
                this.elevatedRecords.set(ballId, {
                    mode: 'zproxy',
                    el,
                    wrapper: ownWrapper,
                    prevStyleAttr: null,
                });
                continue;
            }

            // 方案 B（酒馆公共容器如 #sheld）：快照当前完整计算视觉样式后，再安全提权至 document.body
            const rect = el.getBoundingClientRect();
            const cs = window.getComputedStyle(el);
            const prevStyleAttr = el.getAttribute('style');
            const anchor = document.createComment(`jier-portal-anchor:${ballId}`);
            el.parentElement.insertBefore(anchor, el);

            const snapshotProps = [
                ['position', 'fixed'],
                ['left', `${Math.round(rect.left)}px`],
                ['top', `${Math.round(rect.top)}px`],
                ['right', 'auto'],
                ['bottom', 'auto'],
                ['width', cs.width],
                ['height', cs.height],
                ['display', cs.display === 'inline' ? 'inline-flex' : cs.display],
                ['align-items', cs.alignItems],
                ['justify-content', cs.justifyContent],
                ['background', cs.background],
                ['color', cs.color],
                ['border', cs.border],
                ['border-radius', cs.borderRadius],
                ['box-shadow', cs.boxShadow],
                ['font-size', cs.fontSize],
                ['font-weight', cs.fontWeight],
                ['line-height', cs.lineHeight],
                ['padding', cs.padding],
                ['cursor', cs.cursor],
            ];
            for (const [prop, val] of snapshotProps) {
                if (val && !el.style.getPropertyValue(prop)) {
                    el.style.setProperty(prop, val);
                }
            }

            document.body.appendChild(el);
            el.setAttribute('data-jier-elevated', 'portal');
            this.elevatedRecords.set(ballId, { mode: 'portal', anchor, el, prevStyleAttr });
        }
    }

    /**
     * 将单个已突破的球无痕还原
     */
    restoreElevation(ballId) {
        const rec = this.elevatedRecords.get(ballId);
        if (!rec) return;
        try {
            rec.el.removeAttribute('data-jier-elevated');
            if (rec.mode === 'zproxy') {
                if (rec.wrapper && rec.wrapper.getAttribute('data-jier-z-proxy-for') === ballId) {
                    rec.wrapper.removeAttribute('data-jier-z-proxy-for');
                }
            } else {
                if (rec.prevStyleAttr === null) {
                    rec.el.removeAttribute('style');
                } else {
                    rec.el.setAttribute('style', rec.prevStyleAttr);
                }
                if (rec.anchor && rec.anchor.parentNode) {
                    rec.anchor.parentNode.insertBefore(rec.el, rec.anchor);
                    rec.anchor.remove();
                }
            }
        } catch (err) {
            console.warn('[吉尔总控中心] 归还提权节点异常:', err);
        }
        this.elevatedRecords.delete(ballId);
    }

    restoreAllElevations() {
        for (const ballId of Array.from(this.elevatedRecords.keys())) {
            this.restoreElevation(ballId);
        }
    }

    /**
     * 物理搬迁兜底（reparent 模式）：在聚合面板打开时将真球临时借入槽位，让用户亲手点击
     */
    borrowForReparentSlot(ballId, slotContainer) {
        const el = this.detector.onlineMap.get(ballId);
        if (!el || !el.isConnected || !el.parentNode || !slotContainer) return false;
        if (this.reparentedRecords.has(ballId)) return true;

        const anchor = document.createComment(`jier-reparent-anchor:${ballId}`);
        const prevStyleAttr = el.getAttribute('style');
        el.parentNode.insertBefore(anchor, el);

        el.setAttribute('data-jier-reparented', 'true');
        slotContainer.appendChild(el);
        this.reparentedRecords.set(ballId, { anchor, el, prevStyleAttr });
        return true;
    }

    /**
     * 聚合面板关闭时，将所有物理搬迁借用的真球无痕归还
     */
    returnAllReparented() {
        for (const [ballId, rec] of Array.from(this.reparentedRecords.entries())) {
            const { anchor, el, prevStyleAttr } = rec;
            try {
                el.removeAttribute('data-jier-reparented');
                if (prevStyleAttr === null) {
                    el.removeAttribute('style');
                } else {
                    el.setAttribute('style', prevStyleAttr);
                }
                if (anchor.parentNode) {
                    anchor.parentNode.insertBefore(el, anchor);
                    anchor.remove();
                }
            } catch (err) {
                console.warn('[吉尔总控中心] 归还物理搬迁节点异常:', err);
            }
            this.reparentedRecords.delete(ballId);
        }
    }
}
