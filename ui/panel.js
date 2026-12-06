/**
 * 吉尔总控中心 - 完整控制面板 UI (HubPanel)
 * 集成四视图：
 * 1. 聚合收纳 (dock)：展示当前在线的收纳球（点击唤起原插件、右键透传、支持物理搬迁真球槽、直达扩展页与魔棒项）
 * 2. 图层管控 (layers)：PS 式三层级带拖拽/上下排序、三态一键切、快速缩放、一键统一视觉尺寸、沿边排布
 * 3. 单球精调 (editor)：自定义名称、压缩上传图标与无框透明贴纸模式、闲置半透明/缩小、二档兜底（点击模式、层级突破、关键词）
 * 4. 全局设置与规则 (settings)：外观与三形态快捷配置、总入口形态、发现策略、规则包与备份分离导入导出、离线与黑名单管理、紧急还原
 */

import { escapeHtml, formatDisplayTitle, svgIcon, renderBallIconHtml, hydrateAsyncIcons } from './icons.js?v=1.2.1';
import { computeLauncherZIndex } from './launcher.js?v=1.2.1';
import { SELF_LAUNCHER_ID } from '../core/storage.js?v=1.2.1';

const BANDS = [
    { key: 'top', label: '最高置顶带', hint: '压过几乎全部页面元素' },
    { key: 'mid', label: '工作层带', hint: '浮于扩展抽屉之上、确认框之下' },
    { key: 'low', label: '底层常规带', hint: '浮于聊天之上，打开酒馆设置时自动让路' },
];

const QUICK_EMOJIS = ['🐣', '⭐', '🎨', '📖', '🗺️', '📱', '⚡', '🔧', '🎭', '💬', '🧠', '🎲'];

function downloadJsonFile(filename, dataObj) {
    const blob = new Blob([JSON.stringify(dataObj, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export class HubPanel {
    constructor({ host, storage, detector, styleEngine, actionBridge, autoArranger, getLauncher, onEmergencyReset, onFullRefresh, onBeforeOpen }) {
        this.host = host;
        this.storage = storage;
        this.detector = detector;
        this.styleEngine = styleEngine;
        this.actionBridge = actionBridge;
        this.autoArranger = autoArranger;
        this.getLauncher = getLauncher || (() => null);
        this.onEmergencyReset = onEmergencyReset;
        this.onFullRefresh = onFullRefresh;
        this.onBeforeOpen = onBeforeOpen;
        this.iconUrl = host.resolveAssetUrl('assets/jier-icon.png');

        this.isOpen = false;
        this.activeTab = 'dock'; // 'dock' | 'layers' | 'settings'
        this.editingBallId = null;
        this.dockFilter = 'all'; // 'all' | 'dock' | 'desktop'

        this.backdrop = null;
        this.modal = null;
        this._dragBallId = null;
        this._escHandler = null;
        this._viewportSyncHandler = null;
        this._openedAt = 0;
        this._recenterTimer = null;
        this._panelMetrics = { vw: window.innerWidth || 375, vh: window.innerHeight || 667, offLeft: 0, offTop: 0 };
    }

    mount() {
        if (this.backdrop && this.backdrop.isConnected) return;

        const backdrop = document.createElement('div');
        backdrop.id = 'jier-hub-backdrop';
        backdrop.className = 'jier-backdrop';
        backdrop.setAttribute('data-jier-hub-own', 'true');
        backdrop.style.display = 'none';

        const modal = document.createElement('div');
        modal.id = 'jier-hub-panel';
        modal.className = 'jier-panel';
        modal.setAttribute('data-jier-hub-own', 'true');

        backdrop.appendChild(modal);
        document.body.appendChild(backdrop);

        this.host.applyTauriSurface(modal, 'FreeWindow');

        backdrop.addEventListener('click', (e) => {
            if (e.target !== backdrop) return;
            // 防移动端打开瞬间鬼影点击穿透点到遮罩立刻关闭
            if (e.isTrusted && Date.now() - (this._openedAt || 0) < 220) return;
            this.close();
        });

        // 顶部专门拖动手柄事件委托（避免 render 重写 innerHTML 时重复绑定）
        modal.addEventListener('pointerdown', (e) => {
            const dragBar = e.target?.closest?.('.jier-panel-dragbar');
            if (!dragBar) return;
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            this._startPanelDrag(e);
        });
        modal.addEventListener('dblclick', (e) => {
            if (e.target?.closest?.('.jier-panel-dragbar')) {
                this.recenter({ openIfClosed: false });
            }
        });

        this._escHandler = (e) => {
            if (e.key === 'Escape' && this.isOpen && !this.detector.pickerActive) {
                if (this.editingBallId) {
                    this.editingBallId = null;
                    this.render();
                } else {
                    this.close();
                }
            }
        };
        document.addEventListener('keydown', this._escHandler);

        this._viewportSyncHandler = () => {
            if (!this.isOpen) return;
            this._syncBackdropViewport();
            this._applyPanelPosition({ animate: false });
        };
        window.addEventListener('resize', this._viewportSyncHandler);
        if (window.visualViewport) {
            window.visualViewport.addEventListener('resize', this._viewportSyncHandler);
            window.visualViewport.addEventListener('scroll', this._viewportSyncHandler);
        }

        this.backdrop = backdrop;
        this.modal = modal;
        this.syncTheme();
    }

    /**
     * 精确将遮罩对齐到真实可视视口（彻底抵消标准 SillyTavern 手机端 html{transform; height:0} 或老 WebView 引起的顶部坍缩）
     */
    _syncBackdropViewport() {
        if (!this.backdrop || !this.modal) return { vw: 375, vh: 667, offLeft: 0, offTop: 0 };
        const vv = window.visualViewport;
        const vw = Math.max(240, Math.round(vv?.width || window.innerWidth || document.documentElement.clientWidth || 375));
        const vh = Math.max(240, Math.round(vv?.height || window.innerHeight || document.documentElement.clientHeight || 667));
        const offTop = Math.round(vv?.offsetTop || 0);
        const offLeft = Math.round(vv?.offsetLeft || 0);

        this.backdrop.style.setProperty('top', `${offTop}px`, 'important');
        this.backdrop.style.setProperty('left', `${offLeft}px`, 'important');
        this.backdrop.style.setProperty('right', 'auto', 'important');
        this.backdrop.style.setProperty('bottom', 'auto', 'important');
        this.backdrop.style.setProperty('width', `${vw}px`, 'important');
        this.backdrop.style.setProperty('height', `${vh}px`, 'important');

        // 实测补偿：若宿主给 html/body 加了 transform 导致 position:fixed 原点偏离视口左上角，直接反向补偿至像素级贴合
        try {
            const br = this.backdrop.getBoundingClientRect();
            const driftTop = br.top - offTop;
            const driftLeft = br.left - offLeft;
            if (Math.abs(driftTop) > 1 || Math.abs(driftLeft) > 1) {
                this.backdrop.style.setProperty('top', `${Math.round(offTop - driftTop)}px`, 'important');
                this.backdrop.style.setProperty('left', `${Math.round(offLeft - driftLeft)}px`, 'important');
            }
        } catch {}

        const isMobile = vw <= (this.storage.state.global.mobileBreakpoint || 768);
        const panelW = isMobile ? Math.max(240, vw - 12) : Math.min(760, Math.max(300, vw - 24));
        const panelMaxH = isMobile ? Math.max(240, Math.round(vh * 0.82)) : Math.min(840, Math.max(260, Math.round(vh * 0.86)));
        this.modal.style.width = `${panelW}px`;
        this.modal.style.maxHeight = `${panelMaxH}px`;

        this._panelMetrics = { vw, vh, offLeft, offTop, isMobile, panelW, panelMaxH };
        return this._panelMetrics;
    }

    /**
     * 按当前已保存位置或默认位置，将总控台精确摆放在可视视口安全区内
     */
    _applyPanelPosition({ animate = false } = {}) {
        if (!this.isOpen || !this.modal || !this.backdrop) return;
        const { vw, vh, isMobile } = this._panelMetrics || this._syncBackdropViewport();
        const pw = Math.round(this.modal.offsetWidth || (isMobile ? vw - 12 : Math.min(760, vw - 24)));
        const ph = Math.round(this.modal.offsetHeight || Math.round(vh * 0.65));

        const padX = isMobile ? 6 : 12;
        const padY = 8;
        const minX = padX;
        const maxX = Math.max(minX, vw - pw - padX);
        const minY = padY;
        const maxY = Math.max(minY, vh - ph - padY);

        const devLayout = this.storage.getDeviceLayout();
        const saved = devLayout?.panelPos;
        let left;
        let top;
        if (saved && typeof saved.xRatio === 'number' && typeof saved.yRatio === 'number') {
            left = Math.round(minX + Math.min(1, Math.max(0, saved.xRatio)) * (maxX - minX));
            top = Math.round(minY + Math.min(1, Math.max(0, saved.yRatio)) * (maxY - minY));
        } else {
            // 默认位：桌面端屏幕居中；移动端居中偏下（保证 top >= 8px，绝不飞出屏幕顶部）
            left = Math.round((vw - pw) / 2);
            top = isMobile ? maxY : Math.round((vh - ph) / 2);
        }

        left = Math.min(maxX, Math.max(minX, left));
        top = Math.min(maxY, Math.max(minY, top));

        if (animate) {
            this.modal.classList.add('is-recentering');
            clearTimeout(this._recenterTimer);
            this._recenterTimer = setTimeout(() => this.modal?.classList.remove('is-recentering'), 280);
        } else {
            this.modal.classList.remove('is-recentering');
        }
        this.modal.style.left = `${left}px`;
        this.modal.style.top = `${top}px`;
    }

    /**
     * 顶部专门拖动手柄的自由拖拽逻辑（window 全局捕获防甩脱，松手按端型独立记忆位置）
     */
    _startPanelDrag(e) {
        if (!this.modal || !this.backdrop) return;
        e.preventDefault();
        const m = this._syncBackdropViewport();
        const vw = m.vw;
        const vh = m.vh;
        const pw = Math.round(this.modal.offsetWidth || m.panelW);
        const ph = Math.round(this.modal.offsetHeight || Math.round(vh * 0.65));
        const padX = m.isMobile ? 6 : 12;
        const padY = 8;
        const minX = padX;
        const maxX = Math.max(minX, vw - pw - padX);
        const minY = padY;
        const maxY = Math.max(minY, vh - ph - padY);

        const startX = e.clientX;
        const startY = e.clientY;
        const pid = e.pointerId;
        const startLeft = parseFloat(this.modal.style.left) || Math.round((vw - pw) / 2);
        const startTop = parseFloat(this.modal.style.top) || Math.round((vh - ph) / 2);
        let moved = false;
        let curLeft = startLeft;
        let curTop = startTop;

        this.modal.classList.remove('is-recentering');
        this.modal.classList.add('is-dragging');
        this.backdrop.classList.add('is-dragging-panel');

        const onMove = (me) => {
            if (me.pointerId !== pid) return;
            const dx = me.clientX - startX;
            const dy = me.clientY - startY;
            if (!moved && Math.hypot(dx, dy) > 3) moved = true;
            if (!moved) return;
            me.preventDefault();
            curLeft = Math.round(Math.min(maxX, Math.max(minX, startLeft + dx)));
            curTop = Math.round(Math.min(maxY, Math.max(minY, startTop + dy)));
            this.modal.style.left = `${curLeft}px`;
            this.modal.style.top = `${curTop}px`;
        };

        const cleanup = () => {
            window.removeEventListener('pointermove', onMove, true);
            window.removeEventListener('pointerup', onUp, true);
            window.removeEventListener('pointercancel', onUp, true);
            this.modal?.classList.remove('is-dragging');
            this.backdrop?.classList.remove('is-dragging-panel');
        };

        const onUp = (ue) => {
            if (ue.pointerId !== pid) return;
            cleanup();
            if (!moved) return;
            const xRatio = maxX > minX ? Number(((curLeft - minX) / (maxX - minX)).toFixed(4)) : 0.5;
            const yRatio = maxY > minY ? Number(((curTop - minY) / (maxY - minY)).toFixed(4)) : 0.5;
            this.storage.getDeviceLayout().panelPos = { xRatio, yRatio };
            this.storage.save('panel-moved');
        };

        window.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onUp, true);
    }

    /**
     * 方案 C 一键归位总控台：
     * - 水平方向：始终自主水平居中
     * - 垂直方向：若存在桌面吉尔悬浮入口（浮动母球或贴边条），以当前本悬浮球水平高度为参考校准；若无悬浮球（如仅魔棒模式）则自主屏幕正居中
     */
    recenter({ openIfClosed = false, silent = false } = {}) {
        // 先采样吉尔母球/贴边条的真实屏幕高度（确保在面板遮罩或轮盘切换前拿到准确锚点）
        const launcher = this.getLauncher?.();
        const devLayout = this.storage.getDeviceLayout();
        const launcherMode = devLayout?.launcherMode || 'ball';
        let anchorRect = null;
        if (launcherMode !== 'wand' && launcher) {
            anchorRect = launcher.getAnchorRect();
        }

        const wasClosed = !this.isOpen;
        if (wasClosed) {
            if (!openIfClosed) {
                // 仅重置记忆位置
                devLayout.panelPos = null;
                this.storage.save('panel-recenter');
                return { opened: false, hasLauncherBall: Boolean(anchorRect) };
            }
            this.open();
        }

        const m = this._syncBackdropViewport();
        const vw = m.vw;
        const vh = m.vh;
        const pw = Math.round(this.modal.offsetWidth || m.panelW);
        const ph = Math.round(this.modal.offsetHeight || Math.round(vh * 0.65));
        const padX = m.isMobile ? 6 : 12;
        const padY = 8;
        const minX = padX;
        const maxX = Math.max(minX, vw - pw - padX);
        const minY = padY;
        const maxY = Math.max(minY, vh - ph - padY);

        // 水平方向始终自主居中
        const targetLeft = Math.min(maxX, Math.max(minX, Math.round((vw - pw) / 2)));

        let targetTop;
        let usedLauncherAnchor = false;
        if (anchorRect && anchorRect.width > 0 && anchorRect.height > 0) {
            const backdropTop = this.backdrop.getBoundingClientRect().top;
            const anchorCenterY = anchorRect.top + anchorRect.height / 2 - backdropTop;
            targetTop = Math.min(maxY, Math.max(minY, Math.round(anchorCenterY - ph / 2)));
            usedLauncherAnchor = true;
        } else {
            // 无桌面悬浮球（如仅魔棒模式）：垂直方向也自主屏幕居中
            targetTop = Math.min(maxY, Math.max(minY, Math.round((vh - ph) / 2)));
        }

        const xRatio = maxX > minX ? Number(((targetLeft - minX) / (maxX - minX)).toFixed(4)) : 0.5;
        const yRatio = maxY > minY ? Number(((targetTop - minY) / (maxY - minY)).toFixed(4)) : 0.5;
        devLayout.panelPos = { xRatio, yRatio };
        this.storage.save('panel-recenter');

        if (!wasClosed) {
            this.modal.classList.add('is-recentering');
            clearTimeout(this._recenterTimer);
            this._recenterTimer = setTimeout(() => this.modal?.classList.remove('is-recentering'), 280);
        }
        this.modal.style.left = `${targetLeft}px`;
        this.modal.style.top = `${targetTop}px`;

        if (!silent) {
            this.host.notify(
                usedLauncherAnchor
                    ? '总控台已按吉尔悬浮球高度水平居中归位'
                    : '当前无桌面悬浮球，总控台已屏幕居中归位',
                'info',
            );
        }
        return { opened: true, usedLauncherAnchor, left: targetLeft, top: targetTop };
    }

    syncTheme() {
        const theme = this.storage.state.global.theme || 'fairy';
        if (this.backdrop) this.backdrop.setAttribute('data-jier-theme', theme);
        const toastHost = document.getElementById('jier-hub-toast-host');
        if (toastHost) toastHost.setAttribute('data-jier-theme', theme);
    }

    open(tab = null, editBallId = null) {
        this.onBeforeOpen?.();
        this.mount();
        this.syncTheme();
        // 移至 body 末尾，确保在同为最大 z-index:2147483647 时本面板永远压在预设全屏壳之上
        if (this.backdrop && this.backdrop.parentElement === document.body) {
            document.body.appendChild(this.backdrop);
        }
        if (tab) this.activeTab = tab;
        this.editingBallId = editBallId;
        this.isOpen = true;
        this._openedAt = Date.now();
        this.backdrop.style.display = 'block';
        this._syncBackdropViewport();
        this.detector.scanNow();
        this.render();
    }

    close() {
        if (!this.isOpen) return;
        this.isOpen = false;
        this.editingBallId = null;
        this.actionBridge.returnAllReparented();
        if (this.backdrop) this.backdrop.style.display = 'none';
    }

    toggle() {
        if (this.isOpen) this.close();
        else this.open();
    }

    _displayName(rawName) {
        return formatDisplayTitle(rawName, this.storage.state.global.cleanTitles !== false);
    }

    _getOnlineEntries() {
        const devLayout = this.storage.getDeviceLayout();
        const list = [];
        for (const [ballId, el] of this.detector.onlineMap.entries()) {
            const profile = this.storage.state.profiles[ballId];
            if (!profile) continue;
            const layout = devLayout.items[ballId] || this.storage.ensureItemLayout(ballId);
            list.push({ ballId, el, profile, layout });
        }
        return list;
    }

    /**
     * 一键将当前在线所有已拾取球收纳进聚合面板
     */
    dockAllOnline() {
        const entries = this._getOnlineEntries();
        const devLayout = this.storage.getDeviceLayout();
        for (const { ballId } of entries) {
            const item = devLayout.items[ballId] || this.storage.ensureItemLayout(ballId);
            item.placement = 'dock';
            if (this.storage.state.profiles[ballId]) {
                this.storage.state.profiles[ballId].isNew = false;
            }
        }
        this.storage.save('dock-all');
        this.onFullRefresh?.();
        this.host.notify(`已一键收纳当前在线的 ${entries.length} 个悬浮球`, 'success');
    }

    /**
     * 一键将当前在线所有球放回桌面独立显示
     */
    releaseAllToDesktop() {
        const entries = this._getOnlineEntries();
        const devLayout = this.storage.getDeviceLayout();
        for (const { ballId } of entries) {
            const item = devLayout.items[ballId] || this.storage.ensureItemLayout(ballId);
            item.placement = 'desktop';
        }
        this.storage.save('release-all');
        this.onFullRefresh?.();
        this.host.notify(`已将 ${entries.length} 个悬浮球放回桌面`, 'info');
    }

    render() {
        if (!this.isOpen || !this.modal) return;
        this.syncTheme();
        this.actionBridge.returnAllReparented();

        const isMobile = this.storage.currentDevice === 'mobile';
        const enabled = this.storage.state.global.enabled;
        const entries = this._getOnlineEntries();
        const dockedCount = entries.filter((e) => e.layout.placement === 'dock').length;
        const desktopCount = entries.filter((e) => e.layout.placement === 'desktop').length;
        const newCount = entries.filter((e) => e.profile.isNew).length;

        let bodyHtml = '';
        if (this.editingBallId && this.storage.state.profiles[this.editingBallId]) {
            bodyHtml = this._renderEditorBody(this.editingBallId);
        } else if (this.activeTab === 'dock') {
            bodyHtml = this._renderDockTab(entries);
        } else if (this.activeTab === 'layers') {
            bodyHtml = this._renderLayersTab(entries);
        } else {
            bodyHtml = this._renderSettingsTab(entries);
        }

        this.modal.innerHTML = `
            <div class="jier-panel-dragbar" id="jier-panel-dragbar" title="按住此处拖动总控台窗口（双击一键归位）">
                <span class="jier-panel-dragpill"></span>
            </div>
            <header class="jier-header">
                <div class="jier-brand">
                    <img class="jier-brand-icon" src="${this.iconUrl}" alt="" draggable="false" />
                    <div>
                        <div class="jier-brand-title">吉尔总控中心 <span class="jier-ver-tag">v1.2.1</span></div>
                        <div class="jier-brand-sub">
                            <span class="jier-chip">${svgIcon(isMobile ? 'phone' : 'monitor', 11)}<span>${isMobile ? '移动端配置' : '桌面端配置'}</span></span>
                            <span class="jier-chip">${escapeHtml(this.host.getHostName())}</span>
                            <span class="jier-chip ${enabled ? 'jier-chip-ok' : 'jier-chip-warn'}">${enabled ? '运行中' : '已暂停'}</span>
                        </div>
                    </div>
                </div>
                <div class="jier-header-actions">
                    <button type="button" class="jier-icon-btn" data-action="recenter-panel" title="一键归位（水平居中，垂直对齐吉尔母球高度；无母球时屏幕居中）">${svgIcon('recenter', 15)}</button>
                    <button type="button" class="jier-icon-btn jier-close-btn" data-action="close" title="关闭 (ESC)">${svgIcon('close', 16)}</button>
                </div>
            </header>

            <div class="jier-quickbar ${isMobile ? 'is-mobile-grid' : ''}">
                <button type="button" class="jier-btn jier-btn-primary" data-action="pick-all" title="深度扫描全页面，一键拾取所有遗漏及深层嵌套的悬浮球">${svgIcon('pickAll', 14)}<span>一键拾取全部</span></button>
                <button type="button" class="jier-btn" data-action="dock-all" title="一键收纳当前所有在线悬浮球">${svgIcon('dock', 14)}<span>一键收纳全部</span></button>
                <button type="button" class="jier-btn" data-action="release-all" title="全部放回桌面显示">${svgIcon('desktop', 14)}<span>全部放回桌面</span></button>
                ${
                    isMobile
                        ? ''
                        : `<button type="button" class="jier-btn" data-action="pick-ball" title="手动点击页面上任意单个悬浮球">${svgIcon('target', 14)}<span>点选单个</span></button>`
                }
                <button type="button" class="jier-btn" data-action="arrange-now" title="将桌面保留球按图层顺序沿边整齐排队">${svgIcon('arrange', 14)}<span>沿边理球</span></button>
            </div>

            ${
                this.editingBallId
                    ? ''
                    : `
            <nav class="jier-tabs">
                <button type="button" class="jier-tab ${this.activeTab === 'dock' ? 'is-active' : ''}" data-tab="dock">
                    ${svgIcon('grid', 14)}<span>聚合入口</span><span class="jier-tab-num">${dockedCount}</span>
                </button>
                <button type="button" class="jier-tab ${this.activeTab === 'layers' ? 'is-active' : ''}" data-tab="layers">
                    ${svgIcon('layers', 14)}<span>图层与桌面</span><span class="jier-tab-num">${desktopCount}</span>${newCount > 0 ? `<span class="jier-dot-inline"></span>` : ''}
                </button>
                <button type="button" class="jier-tab ${this.activeTab === 'settings' ? 'is-active' : ''}" data-tab="settings">
                    ${svgIcon('gear', 14)}<span>设置与外观</span>
                </button>
            </nav>
            `
            }

            <div class="jier-body">
                ${bodyHtml}
            </div>
        `;

        hydrateAsyncIcons(this.modal, this.storage);
        this._mountReparentSlots(entries);
        this._bindPanelEvents();
        this._syncBackdropViewport();
        this._applyPanelPosition({ animate: false });
    }

    /**
     * Tab 1：聚合入口（点击直接打开各插件页面 + 全部/收纳/桌面三段切换 + 上2下3卡片快捷钮）
     */
    _renderDockTab(entries) {
        const bandRank = { top: 3, mid: 2, low: 1 };
        const dockOnlyCount = entries.filter((e) => e.layout.placement === 'dock').length;
        const desktopOnlyCount = entries.filter((e) => e.layout.placement === 'desktop').length;

        const filtered = entries
            .filter((e) => {
                if (this.dockFilter === 'dock') return e.layout.placement === 'dock';
                if (this.dockFilter === 'desktop') return e.layout.placement === 'desktop';
                return true;
            })
            .slice()
            .sort((a, b) => {
                const diff = (bandRank[b.layout.layerBand] || 1) - (bandRank[a.layout.layerBand] || 1);
                if (diff !== 0) return diff;
                return (b.layout.order || 0) - (a.layout.order || 0);
            });

        const emptyTitle =
            this.dockFilter === 'desktop'
                ? '当前没有留在桌面的在线悬浮球'
                : this.dockFilter === 'dock'
                    ? '当前没有已收纳的在线悬浮球'
                    : '当前还没有纳管到在线悬浮球';
        const emptyHint =
            this.dockFilter === 'desktop'
                ? '可切换到 <b>“全部”</b> 或点卡片左上角图标将悬浮球放回桌面'
                : '点击上方 <b>“一键拾取全部”</b> 或 <b>“一键收纳全部”</b> 即可快速收录';

        const cardsHtml =
            filtered.length === 0
                ? `<div class="jier-empty">
                        <img class="jier-empty-chick" src="${this.iconUrl}" alt="" draggable="false" />
                        <div>${emptyTitle}</div>
                        <div class="jier-muted">${emptyHint}</div>
                   </div>`
                : `<div class="jier-dock-grid">
                        ${filtered
                            .map(({ ballId, profile, layout }) => {
                                const isReparent = profile.advanced?.triggerMode === 'reparent';
                                const shortName = this._displayName(profile.name);
                                const isDesktop = layout.placement === 'desktop';
                                const isDock = layout.placement === 'dock';
                                const statusTag = layout.placement === 'hidden' ? '<span class="jier-mini-tag is-dim">隐藏</span>' : '';
                                return `
                                <div class="jier-dock-card ${profile.isNew ? 'is-new' : ''}" data-ball-id="${escapeHtml(ballId)}">
                                    <div class="jier-dock-card-tools is-top is-split">
                                        <button type="button" class="jier-micro-btn ${isDesktop ? 'is-active' : ''}" data-action="set-placement" data-val="desktop" data-ball-id="${escapeHtml(ballId)}" title="放到桌面显示（受图层与缩放管控）">${svgIcon('desktop', 12)}</button>
                                        <button type="button" class="jier-micro-btn ${isDock ? 'is-active' : ''}" data-action="set-placement" data-val="dock" data-ball-id="${escapeHtml(ballId)}" title="单独收进聚合入口（原地隐身）">${svgIcon('dock', 12)}</button>
                                    </div>
                                    ${
                                        isReparent
                                            ? `<div class="jier-reparent-slot" data-reparent-ball="${escapeHtml(ballId)}"></div>`
                                            : `<button type="button" class="jier-dock-trigger" data-action="trigger-ball" data-ball-id="${escapeHtml(ballId)}" title="左键打开插件，右键透传原球右键菜单">
                                                    <span class="jier-dock-icon-box" style="${profile.originalPreview?.bg ? `--jier-prev-bg:${escapeHtml(profile.originalPreview.bg)};` : ''}">
                                                        ${renderBallIconHtml(profile, this.detector, this.storage)}
                                                    </span>
                                               </button>`
                                    }
                                    <div class="jier-dock-card-tools is-bottom">
                                        <button type="button" class="jier-micro-btn" data-action="release-free" data-ball-id="${escapeHtml(ballId)}" title="归于自由：退出管控并退回未拾取态（不拉黑，点一键拾取全部可再收回）">${svgIcon('free', 12)}</button>
                                        <button type="button" class="jier-micro-btn is-danger" data-action="ignore-ball" data-ball-id="${escapeHtml(ballId)}" title="永久拉黑：移出且一键拾取全部也会永远跳过">${svgIcon('ban', 12)}</button>
                                        <button type="button" class="jier-micro-btn" data-action="edit-ball" data-ball-id="${escapeHtml(ballId)}" title="详细编辑名称、图标、缩放与触发方式">${svgIcon('edit', 12)}</button>
                                    </div>
                                    <div class="jier-dock-label" title="${escapeHtml(profile.name)}">
                                        ${statusTag}${escapeHtml(shortName)}
                                    </div>
                                </div>`;
                            })
                            .join('')}
                   </div>`;

        const wandItems = this.host.listWandMenuItems();
        const extDrawers = this.host.listExtensionDrawers();
        const onlineIds = new Set(entries.map((e) => e.ballId));
        const offlineCount = Object.keys(this.storage.state.profiles).filter((id) => !onlineIds.has(id)).length;
        const ignoredCount = (this.storage.state.ignored || []).length;

        return `
            <div class="jier-section-head">
                <span class="jier-section-title">在线插件快捷入口（左键打开 / 右键透传）</span>
                <div class="jier-seg jier-dock-filter" role="tablist" aria-label="视图筛选">
                    <button type="button" class="jier-seg-btn ${this.dockFilter === 'all' ? 'is-on' : ''}" data-action="set-dock-filter" data-val="all">全部 (${entries.length})</button>
                    <button type="button" class="jier-seg-btn ${this.dockFilter === 'dock' ? 'is-on' : ''}" data-action="set-dock-filter" data-val="dock">收纳 (${dockOnlyCount})</button>
                    <button type="button" class="jier-seg-btn ${this.dockFilter === 'desktop' ? 'is-on' : ''}" data-action="set-dock-filter" data-val="desktop">桌面 (${desktopOnlyCount})</button>
                </div>
            </div>
            ${cardsHtml}

            ${
                offlineCount > 0 || ignoredCount > 0
                    ? `<div class="jier-status-strip">
                            ${offlineCount > 0 ? `<span class="jier-inline-ico">${svgIcon('moon', 13)}<span>离线记忆球：<b>${offlineCount}</b> 个（切回对应角色卡自动上线）</span></span>` : ''}
                            ${ignoredCount > 0 ? `<button type="button" class="jier-pill-btn jier-inline-ico" data-tab="settings">${svgIcon('ban', 12)}<span>永久黑名单已屏蔽 ${ignoredCount} 个（查看/恢复）</span></button>` : ''}
                       </div>`
                    : ''
            }

            ${
                wandItems.length > 0
                    ? `
            <details class="jier-collapse">
                <summary><span class="jier-inline-ico">${svgIcon('wand', 13)}<span>左下角魔棒菜单快捷直达 (${wandItems.length})</span></span></summary>
                <div class="jier-pill-list">
                    ${wandItems
                        .map(
                            (w, idx) =>
                                `<button type="button" class="jier-pill-btn" data-action="trigger-wand-item" data-wand-index="${idx}">${escapeHtml(w.label)}</button>`,
                        )
                        .join('')}
                </div>
            </details>`
                    : ''
            }

            ${
                extDrawers.length > 0
                    ? `
            <details class="jier-collapse">
                <summary><span class="jier-inline-ico">${svgIcon('puzzle', 13)}<span>酒馆已安装扩展设置页直达 (${extDrawers.length})</span></span></summary>
                <div class="jier-pill-list">
                    ${extDrawers
                        .map(
                            (d) =>
                                `<button type="button" class="jier-pill-btn" data-action="open-drawer-by-title" data-drawer-title="${escapeHtml(d.title)}">${escapeHtml(d.title)}</button>`,
                        )
                        .join('')}
                </div>
            </details>`
                    : ''
            }
        `;
    }

    /**
     * 渲染吉尔母球自身的轻量预览图标 HTML（支持默认小鸡 / 本地上传缓存 / 外链图片）
     */
    _renderLauncherIconHtml() {
        const ic = this.storage.state.global?.launcherIcon || { type: 'default', value: '' };
        if (ic.type === 'url' && ic.value && ic.value.trim()) {
            return `<img class="jier-ball-img" src="${escapeHtml(ic.value.trim())}" alt="吉尔母球" />`;
        }
        if (ic.type === 'upload' && ic.value) {
            const cached = this.storage.icons.cache.get(ic.value);
            if (cached) return `<img class="jier-ball-img" src="${cached}" alt="吉尔母球" />`;
            return `<img class="jier-ball-img" data-async-icon="${escapeHtml(ic.value)}" src="${this.iconUrl}" alt="吉尔母球" />`;
        }
        return `<img class="jier-ball-img" src="${this.iconUrl}" alt="吉尔母球" />`;
    }

    /**
     * 获取指定层级带内按 order 降序排列的完整 ID 列表（含处于当前带的吉尔总控母球 __jier_self__）
     */
    _getOrderedBandMembers(bandKey, desktopEntries = null) {
        const devLayout = this.storage.getDeviceLayout();
        const launcherMode = devLayout.launcherMode || 'ball';
        const launcherBand = devLayout.launcherLayerBand || 'top';
        const showSelf = launcherMode !== 'wand' && launcherBand === bandKey;
        const rawSelfOrder = Number(devLayout.launcherOrder);
        const selfOrder = Number.isFinite(rawSelfOrder) && rawSelfOrder > 0 ? rawSelfOrder : 450;

        const baseDesktop = desktopEntries || this._getOnlineEntries().filter((e) => e.layout.placement === 'desktop');
        const members = baseDesktop
            .filter((e) => (e.layout.layerBand || 'low') === bandKey)
            .map((entry) => ({ isSelf: false, id: entry.ballId, order: Number(entry.layout.order) || 0, entry }));

        if (showSelf) {
            members.push({ isSelf: true, id: SELF_LAUNCHER_ID, order: selfOrder, entry: null });
        }

        members.sort((a, b) => {
            if (b.order !== a.order) return b.order - a.order;
            return a.isSelf ? -1 : b.isSelf ? 1 : 0;
        });
        return members;
    }

    _renderSelfLayerRow(indexInBand, totalInBand, bandKey) {
        const devLayout = this.storage.getDeviceLayout();
        const launcherMode = devLayout.launcherMode || 'ball';
        const launcherBand = devLayout.launcherLayerBand || 'top';
        const launcherSize = Number(devLayout.launcherSize) || 54;
        const launcherOpPct = Math.round((Number(devLayout.launcherOpacity) ?? 0.96) * 100);
        const launcherZ = computeLauncherZIndex(devLayout);
        const selfModeLabel = launcherMode === 'edge' ? '贴边条' : '浮动母球';

        return `
            <div class="jier-layer-row jier-self-row"
                 draggable="true"
                 data-self-launcher="true"
                 data-ball-id="${SELF_LAUNCHER_ID}"
                 data-row-band="${bandKey}">
                <div class="jier-layer-main">
                    <span class="jier-drag-handle" title="拖拽调整吉尔母球顺序或跨层">⋮⋮</span>
                    <span class="jier-row-icon jier-self-icon-box">${this._renderLauncherIconHtml()}</span>
                    <div class="jier-row-info">
                        <div class="jier-row-name">
                            <span>吉尔总控母球</span>
                            <span class="jier-badge-self">总控自身</span>
                            <span class="jier-badge-z">z:${launcherZ}</span>
                        </div>
                        <div class="jier-row-meta">
                            <span>${selfModeLabel} · ${launcherSize}px · 透明度 ${launcherOpPct}%${devLayout.launcherIdleShrink ? ' · 闲置缩小' : ''}${devLayout.launcherDockMode === 'snap' ? ' · 自动贴边' : devLayout.launcherDockMode === 'free' ? ' · 自由停放' : ''}${devLayout.launcherEdgeTuck ? ' · 贴边半埋' : ''}</span>
                        </div>
                    </div>
                </div>
                <div class="jier-row-actions">
                    ${
                        launcherMode === 'ball'
                            ? `<label class="jier-scale-inline" title="快捷调节吉尔母球大小">
                                    <input type="range" min="36" max="76" step="2" value="${launcherSize}" data-action="quick-launcher-size" />
                                    <span class="jier-scale-val">${launcherSize}px</span>
                               </label>`
                            : ''
                    }
                    <select class="jier-select jier-select-xs" data-action="set-launcher-band" title="调节吉尔母球自身层级带">
                        <option value="top" ${launcherBand === 'top' ? 'selected' : ''}>置顶带</option>
                        <option value="mid" ${launcherBand === 'mid' ? 'selected' : ''}>工作层</option>
                        <option value="low" ${launcherBand === 'low' ? 'selected' : ''}>底层带</option>
                    </select>
                    <button type="button" class="jier-micro-btn" data-action="move-layer" data-dir="up" data-ball-id="${SELF_LAUNCHER_ID}" ${indexInBand <= 0 ? 'disabled' : ''} title="上移一层（浮在上面 / 沿边排前面）">${svgIcon('up', 13)}</button>
                    <button type="button" class="jier-micro-btn" data-action="move-layer" data-dir="down" data-ball-id="${SELF_LAUNCHER_ID}" ${indexInBand >= totalInBand - 1 ? 'disabled' : ''} title="下移一层（排在下面）">${svgIcon('down', 13)}</button>
                    <button type="button" class="jier-btn jier-btn-xs" data-action="edit-launcher" title="换图、调透明度、闲置缩小与入口形态">管理自身</button>
                </div>
            </div>
        `;
    }

    /**
     * Tab 2：PS 式图层与桌面深度管控（含吉尔母球自身同台排序、换层与快捷微调）
     */
    _renderLayersTab(entries) {
        const global = this.storage.state.global;
        const desktopEntries = entries.filter((e) => e.layout.placement === 'desktop');
        const otherEntries = entries.filter((e) => e.layout.placement !== 'desktop');

        const bandsHtml = BANDS.map((band) => {
            const members = this._getOrderedBandMembers(band.key, desktopEntries);

            return `
                <div class="jier-band jier-band-${band.key}" data-band="${band.key}">
                    <div class="jier-band-head">
                        <span class="jier-band-title"><span class="jier-band-dot jier-dot-${band.key}"></span>${band.label}</span>
                        <span class="jier-band-hint">${band.hint}</span>
                    </div>
                    <div class="jier-band-list" data-drop-band="${band.key}">
                        ${
                            members.length === 0
                                ? `<div class="jier-band-empty">暂无留在此层的桌面球（可将其他球拖拽或切换至此）</div>`
                                : members
                                      .map((m, idx) =>
                                          m.isSelf
                                              ? this._renderSelfLayerRow(idx, members.length, band.key)
                                              : this._renderLayerRow(m.entry, idx, members.length, band.key),
                                      )
                                      .join('')
                        }
                    </div>
                </div>
            `;
        }).join('');

        return `
            <div class="jier-desktop-tools">
                <div class="jier-tool-group">
                    <span class="jier-tool-label">统一视觉尺寸</span>
                    <input type="number" class="jier-num-input" id="jier-unify-px" min="24" max="96" value="${escapeHtml(global.unifiedTargetPx || 44)}" />
                    <span class="jier-muted">px</span>
                    <button type="button" class="jier-btn jier-btn-sm" data-action="unify-size">一键统一桌面球大小</button>
                </div>
                <div class="jier-tool-group">
                    <select class="jier-select jier-select-sm" id="jier-arrange-side">
                        <option value="right" ${global.arrangeSide !== 'left' ? 'selected' : ''}>右侧屏边</option>
                        <option value="left" ${global.arrangeSide === 'left' ? 'selected' : ''}>左侧屏边</option>
                    </select>
                    <button type="button" class="jier-btn jier-btn-sm" data-action="arrange-side">按图层排队</button>
                    <button type="button" class="jier-btn jier-btn-sm" data-action="clear-pos" title="清除非接管球的排布坐标，恢复各球原本位置">解除排布</button>
                </div>
                <div class="jier-tool-group jier-batch-dock-group">
                    <span class="jier-tool-label">一键贴边/半埋（含母球）</span>
                    <button type="button" class="jier-btn jier-btn-sm" data-action="batch-dock-mode" data-val="snap" title="为全部在线桌面球与吉尔母球一键开启自动贴边">全员自动贴边</button>
                    <button type="button" class="jier-btn jier-btn-sm" data-action="batch-dock-mode" data-val="free" title="为全部在线桌面球与吉尔母球一键设为自由停放（关闭原插件强制靠边）">全员自由停放</button>
                    <button type="button" class="jier-btn jier-btn-sm" data-action="batch-edge-tuck" data-val="on" title="为全部在线桌面球与吉尔母球一键开启贴边半埋（靠边闲置藏一半，手机端首触先探出）">全开半埋</button>
                    <button type="button" class="jier-btn jier-btn-sm" data-action="batch-edge-tuck" data-val="off" title="一键关闭全部在线桌面球与吉尔母球的贴边半埋（含原插件自带半埋）">全关半埋</button>
                    <button type="button" class="jier-btn jier-btn-sm" data-action="batch-dock-mode" data-val="native" title="全部恢复原插件默认停靠与半埋行为">恢复原默认</button>
                </div>
            </div>

            <div class="jier-hint-bar jier-inline-ico">
                ${svgIcon('spark', 13)}<span>列表越靠上叠放层级越高（${this.storage.currentDevice === 'mobile' ? '点上下箭头即可调整顺序' : '支持拖拽或点上下箭头调整'}，让低层级 B 球稳稳浮在 A 球之上）</span>
            </div>

            ${bandsHtml}

            <div class="jier-band jier-band-other">
                <div class="jier-band-head">
                    <span class="jier-band-title jier-inline-ico">${svgIcon('dock', 13)}<span>已收纳 / 已隐藏的在线悬浮球 (${otherEntries.length})</span></span>
                    <span class="jier-band-hint">点“桌面”单个放回桌面，点右侧释放图标可归于自由</span>
                </div>
                <div class="jier-band-list">
                    ${
                        otherEntries.length === 0
                            ? `<div class="jier-band-empty">当前没有已收纳或已隐藏的在线悬浮球</div>`
                            : otherEntries.map((entry) => this._renderLayerRow(entry, -1, 0, null)).join('')
                    }
                </div>
            </div>
        `;
    }

    _renderLayerRow({ ballId, profile, layout }, indexInBand, totalInBand, bandKey) {
        const scalePct = Math.round((Number(layout.scale) || 1) * 100);
        const shortName = this._displayName(profile.name);
        const trappedWarn =
            layout.placement === 'desktop' &&
            profile.trapInfo?.trapped &&
            !profile.advanced?.elevateLayer;

        const zPreview = layout.placement === 'desktop' ? this.styleEngine.computeZIndex(layout) : null;

        return `
            <div class="jier-layer-row ${profile.isNew ? 'is-new' : ''}"
                 draggable="${bandKey ? 'true' : 'false'}"
                 data-ball-id="${escapeHtml(ballId)}"
                 data-row-band="${bandKey || ''}">
                <div class="jier-layer-main">
                    ${bandKey ? `<span class="jier-drag-handle" title="拖拽排序">⋮⋮</span>` : ''}
                    <span class="jier-row-icon">${renderBallIconHtml(profile, this.detector, this.storage)}</span>
                    <div class="jier-row-info">
                        <div class="jier-row-name">
                            <span title="${escapeHtml(profile.name)}">${escapeHtml(shortName)}</span>
                            ${profile.isNew ? `<span class="jier-badge-new">新发现</span>` : ''}
                            ${zPreview !== null ? `<span class="jier-badge-z">z:${zPreview}</span>` : ''}
                            ${
                                trappedWarn
                                    ? `<button type="button" class="jier-badge-trap jier-inline-ico" data-action="toggle-elevate" data-ball-id="${escapeHtml(ballId)}" title="${escapeHtml(profile.trapInfo.reason)}，点击开启层级突破">${svgIcon('warn', 11)}<span>被锁死·点此突破</span></button>`
                                    : ''
                            }
                            ${
                                profile.advanced?.elevateLayer
                                    ? `<button type="button" class="jier-badge-elevated jier-inline-ico" data-action="toggle-elevate" data-ball-id="${escapeHtml(ballId)}" title="点击关闭层级突破并还原">${svgIcon('rocket', 11)}<span>已突破</span></button>`
                                    : ''
                            }
                            ${profile.fingerprint?.inShadow ? `<span class="jier-badge-free jier-inline-ico" title="已穿透 open Shadow DOM 精准锁定内部按钮">${svgIcon('shadow', 11)}<span>Shadow</span></span>` : ''}
                            ${layout.placement === 'desktop' && layout.dockMode === 'snap' ? `<span class="jier-badge-free">自动贴边</span>` : ''}
                            ${layout.placement === 'desktop' && layout.dockMode === 'free' ? `<span class="jier-badge-free">自由停放</span>` : ''}
                            ${layout.placement === 'desktop' && layout.edgeTuck ? `<span class="jier-badge-elevated">贴边半埋</span>` : ''}
                        </div>
                        <div class="jier-row-controls">
                            <div class="jier-seg">
                                <button type="button" class="jier-seg-btn ${layout.placement === 'desktop' ? 'is-on' : ''}" data-action="set-placement" data-ball-id="${escapeHtml(ballId)}" data-val="desktop" title="单个放回桌面并接受图层/大小管控">桌面</button>
                                <button type="button" class="jier-seg-btn ${layout.placement === 'dock' ? 'is-on' : ''}" data-action="set-placement" data-ball-id="${escapeHtml(ballId)}" data-val="dock" title="收进聚合入口">收纳</button>
                                <button type="button" class="jier-seg-btn ${layout.placement === 'hidden' ? 'is-on' : ''}" data-action="set-placement" data-ball-id="${escapeHtml(ballId)}" data-val="hidden" title="彻底隐藏">隐藏</button>
                            </div>
                            ${
                                layout.placement === 'desktop'
                                    ? `
                                <select class="jier-select jier-select-xs" data-action="set-band" data-ball-id="${escapeHtml(ballId)}" title="切换所属层级带">
                                    <option value="top" ${layout.layerBand === 'top' ? 'selected' : ''}>置顶带</option>
                                    <option value="mid" ${layout.layerBand === 'mid' ? 'selected' : ''}>工作带</option>
                                    <option value="low" ${layout.layerBand === 'low' ? 'selected' : ''}>常规带</option>
                                </select>
                                <div class="jier-scale-inline" title="调整此悬浮球大小">
                                    <input type="range" min="40" max="160" step="5" value="${scalePct}" data-action="quick-scale" data-ball-id="${escapeHtml(ballId)}" />
                                    <span class="jier-scale-val">${scalePct}%</span>
                                </div>`
                                    : ''
                            }
                        </div>
                    </div>
                </div>
                <div class="jier-row-actions">
                    ${
                        bandKey
                            ? `
                        <button type="button" class="jier-micro-btn" data-action="move-layer" data-dir="up" data-ball-id="${escapeHtml(ballId)}" ${indexInBand <= 0 ? 'disabled' : ''} title="上移一层（浮在上面）">${svgIcon('up', 13)}</button>
                        <button type="button" class="jier-micro-btn" data-action="move-layer" data-dir="down" data-ball-id="${escapeHtml(ballId)}" ${indexInBand >= totalInBand - 1 ? 'disabled' : ''} title="下移一层">${svgIcon('down', 13)}</button>`
                            : ''
                    }
                    <button type="button" class="jier-micro-btn" data-action="trigger-ball" data-ball-id="${escapeHtml(ballId)}" title="打开此插件">${svgIcon('play', 12)}</button>
                    <button type="button" class="jier-micro-btn" data-action="release-free" data-ball-id="${escapeHtml(ballId)}" title="归于自由：退出管控并退回未拾取态（不拉黑，点一键拾取全部可收回）">${svgIcon('free', 12)}</button>
                    <button type="button" class="jier-micro-btn" data-action="edit-ball" data-ball-id="${escapeHtml(ballId)}" title="详细编辑">${svgIcon('edit', 12)}</button>
                </div>
            </div>
        `;
    }

    /**
     * Tab 3（子视图）：单球精细编辑
     */
    _renderEditorBody(ballId) {
        const profile = this.storage.state.profiles[ballId];
        const layout = this.storage.getItemLayout(ballId);
        const icon = profile.icon || { type: 'original', value: '', stripFrame: false };
        const adv = profile.advanced || {};
        const scalePct = Math.round((Number(layout.scale) || 1) * 100);
        const idleOpPct = Math.round((Number(layout.idleOpacity) || 0.35) * 100);
        const idleScalePct = Math.round((Number(layout.idleScale) || 0.65) * 100);

        return `
            <div class="jier-editor-top">
                <button type="button" class="jier-btn jier-btn-sm" data-action="editor-back">${svgIcon('back', 13)}<span>返回列表</span></button>
                <span class="jier-editor-title" title="${escapeHtml(profile.name)}">精细管控：${escapeHtml(this._displayName(profile.name))}</span>
                <button type="button" class="jier-btn jier-btn-sm" data-action="trigger-ball" data-ball-id="${escapeHtml(ballId)}">${svgIcon('play', 12)}<span>测试打开</span></button>
            </div>

            <div class="jier-form-grid">
                <div class="jier-card">
                    <div class="jier-card-title">基础信息与归属</div>
                    <label class="jier-field">
                        <span>显示名称</span>
                        <input type="text" class="jier-input" id="jier-ed-name" value="${escapeHtml(profile.name)}" maxlength="48" />
                    </label>
                    <div class="jier-field">
                        <span>归属状态（当前端：${this.storage.currentDevice === 'mobile' ? '移动端' : '桌面端'}）</span>
                        <div class="jier-seg">
                            <button type="button" class="jier-seg-btn ${layout.placement === 'desktop' ? 'is-on' : ''}" data-action="ed-placement" data-val="desktop">桌面受控</button>
                            <button type="button" class="jier-seg-btn ${layout.placement === 'dock' ? 'is-on' : ''}" data-action="ed-placement" data-val="dock">收进聚合</button>
                            <button type="button" class="jier-seg-btn ${layout.placement === 'hidden' ? 'is-on' : ''}" data-action="ed-placement" data-val="hidden">彻底隐藏</button>
                        </div>
                    </div>
                    <div class="jier-field">
                        <span>桌面层级带</span>
                        <select class="jier-select" id="jier-ed-band">
                            <option value="top" ${layout.layerBand === 'top' ? 'selected' : ''}>最高置顶带（压过几乎一切）</option>
                            <option value="mid" ${layout.layerBand === 'mid' ? 'selected' : ''}>工作层带（抽屉之上、弹窗之下）</option>
                            <option value="low" ${layout.layerBand === 'low' ? 'selected' : ''}>底层常规带（打开酒馆设置自动让路）</option>
                        </select>
                    </div>
                </div>

                <div class="jier-card">
                    <div class="jier-card-title">大小控制与闲置防打扰（桌面球生效）</div>
                    <div class="jier-field">
                        <span>缩放大小：<b id="jier-ed-scale-readout">${scalePct}%</b></span>
                        <input type="range" id="jier-ed-scale" min="40" max="180" step="5" value="${scalePct}" />
                        <div class="jier-pill-list">
                            ${[60, 80, 100, 120, 140]
                                .map((p) => `<button type="button" class="jier-pill-btn" data-action="ed-scale-preset" data-val="${p}">${p}%</button>`)
                                .join('')}
                        </div>
                    </div>
                    <label class="jier-check-row">
                        <input type="checkbox" id="jier-ed-idle-fade" ${layout.idleFade ? 'checked' : ''} />
                        <span>开启闲置半透明（悬停/轻触恢复 100%）</span>
                    </label>
                    <div class="jier-field jier-sub-field ${layout.idleFade ? '' : 'is-dim'}">
                        <span>闲置透明度：<b id="jier-ed-idle-op-readout">${idleOpPct}%</b></span>
                        <input type="range" id="jier-ed-idle-op" min="15" max="90" step="5" value="${idleOpPct}" />
                    </div>
                    <label class="jier-check-row">
                        <input type="checkbox" id="jier-ed-idle-shrink" ${layout.idleShrink ? 'checked' : ''} />
                        <span>开启闲置自动缩小（悬停/轻触恢复设定大小）</span>
                    </label>
                    <div class="jier-field jier-sub-field ${layout.idleShrink ? '' : 'is-dim'}">
                        <span>闲置缩小倍率：<b id="jier-ed-idle-sc-readout">${idleScalePct}%</b></span>
                        <input type="range" id="jier-ed-idle-sc" min="35" max="100" step="5" value="${idleScalePct}" />
                    </div>
                    <div class="jier-field" style="margin-top:6px;">
                        <span>桌面停靠与自动贴边（可覆盖原插件自带贴边或半埋）</span>
                        <div class="jier-seg">
                            <button type="button" class="jier-seg-btn ${(layout.dockMode || 'native') === 'native' ? 'is-on' : ''}" data-action="ed-set-dock-mode" data-val="native" title="保持原插件自己的拖拽与贴边习性">原插件默认</button>
                            <button type="button" class="jier-seg-btn ${layout.dockMode === 'free' ? 'is-on' : ''}" data-action="ed-set-dock-mode" data-val="free" title="吉尔接管定位：拖哪停哪，彻底关闭原插件自动靠边与半埋">自由停放</button>
                            <button type="button" class="jier-seg-btn ${layout.dockMode === 'snap' ? 'is-on' : ''}" data-action="ed-set-dock-mode" data-val="snap" title="吉尔接管定位：松手自动平滑吸到较近的左/右边缘">自动贴边</button>
                        </div>
                    </div>
                    <label class="jier-check-row">
                        <input type="checkbox" id="jier-ed-edge-tuck" ${layout.edgeTuck ? 'checked' : ''} />
                        <span>开启贴边半埋（靠左/右屏边闲置自动藏入一半，悬停或手机首触先探出防误触）</span>
                    </label>
                    <div class="jier-muted" style="font-size:11px;margin-top:2px;">
                        提示：原插件自带自动贴边/半埋的球选「自由停放」即可彻底关闭；同时开「自动贴边 + 贴边半埋」会在吸边后自动半埋。
                    </div>
                </div>

                <div class="jier-card">
                    <div class="jier-card-title">图标自定义（上传自动压缩 128×128 存本地库，不占酒馆配置）</div>
                    <div class="jier-icon-preview-row">
                        <span class="jier-dock-icon-box jier-lg-preview">${renderBallIconHtml(profile, this.detector, this.storage)}</span>
                        <select class="jier-select" id="jier-ed-icon-type">
                            <option value="original" ${icon.type === 'original' ? 'selected' : ''}>保持原悬浮球视觉</option>
                            <option value="emoji" ${icon.type === 'emoji' ? 'selected' : ''}>Emoji 表情图标</option>
                            <option value="fa" ${icon.type === 'fa' ? 'selected' : ''}>FontAwesome 图标类名</option>
                            <option value="url" ${icon.type === 'url' ? 'selected' : ''}>外部图片链接 (URL)</option>
                            <option value="upload" ${icon.type === 'upload' ? 'selected' : ''}>本地上传压缩图片</option>
                        </select>
                    </div>

                    <div id="jier-ed-icon-inputs">
                        ${
                            icon.type === 'emoji'
                                ? `<input type="text" class="jier-input" id="jier-ed-icon-val" value="${escapeHtml(icon.value || '⭐')}" placeholder="输入任意 Emoji" />
                                   <div class="jier-pill-list">${QUICK_EMOJIS.map((em) => `<button type="button" class="jier-pill-btn" data-action="ed-pick-emoji" data-val="${em}">${em}</button>`).join('')}</div>`
                                : icon.type === 'fa'
                                    ? `<input type="text" class="jier-input" id="jier-ed-icon-val" value="${escapeHtml(icon.value || 'fa-solid fa-star')}" placeholder="例如 fa-solid fa-wand-magic-sparkles" />`
                                    : icon.type === 'url'
                                        ? `<input type="url" class="jier-input" id="jier-ed-icon-val" value="${escapeHtml(icon.value || '')}" placeholder="https://example.com/icon.png" />`
                                        : icon.type === 'upload'
                                            ? `<label class="jier-upload-btn">
                                                    ${svgIcon('upload', 14)}<span>选择本地图片（自动裁切压缩 ≤ 15KB）</span>
                                                    <input type="file" id="jier-ed-icon-file" accept="image/*" hidden />
                                               </label>`
                                            : `<div class="jier-muted">当前使用原悬浮球自带的外观。</div>`
                        }
                    </div>

                    ${
                        icon.type !== 'original'
                            ? `<label class="jier-check-row" style="margin-top:4px;">
                                    <input type="checkbox" id="jier-ed-strip-frame" ${icon.stripFrame ? 'checked' : ''} />
                                    <span>隐藏原球边框与底色（上传透明 PNG 可化身无框贴纸）</span>
                               </label>`
                            : ''
                    }

                    <label class="jier-check-row" style="margin-top:4px;">
                        <input type="checkbox" id="jier-ed-preserve-orig" ${adv.preserveOriginalVisual ? 'checked' : ''} />
                        <span>桌面独立球保留原视觉（仅在轮盘与聚合面板换图标）</span>
                    </label>
                    ${
                        icon.type !== 'original' && adv.preserveOriginalVisual
                            ? `<div class="jier-warn-box jier-inline-ico" style="margin-top:6px;">${svgIcon('warn', 13)}<span>当前已开启「桌面保留原视觉」，新图标仅在轮盘与收纳面板生效；取消上方勾选即可同步应用到桌面悬浮球。</span></div>`
                            : ''
                    }
                </div>

                <div class="jier-card">
                    <div class="jier-card-title">二档高级兼容兜底</div>
                    <div class="jier-field">
                        <span>点击唤醒模式（若在轮盘或聚合面板点不开请切换）</span>
                        <select class="jier-select" id="jier-ed-trigger">
                            <option value="auto" ${adv.triggerMode === 'auto' ? 'selected' : ''}>智能组合（推荐：完整指针序列 + click）</option>
                            <option value="click" ${adv.triggerMode === 'click' ? 'selected' : ''}>仅标准单击 (click)</option>
                            <option value="pointer" ${adv.triggerMode === 'pointer' ? 'selected' : ''}>仅指针按下抬起（防闪开闪关）</option>
                            <option value="child" ${adv.triggerMode === 'child' ? 'selected' : ''}>穿透点击内部子按钮</option>
                            <option value="reparent" ${adv.triggerMode === 'reparent' ? 'selected' : ''}>物理搬迁真球（极端顽固球兜底）</option>
                        </select>
                    </div>

                    <label class="jier-check-row">
                        <input type="checkbox" id="jier-ed-elevate" ${adv.elevateLayer ? 'checked' : ''} />
                        <span>开启“层级突破（节点提权）”——突破低层级父容器锁死</span>
                    </label>
                    ${
                        profile.trapInfo?.trapped
                            ? `<div class="jier-warn-box jier-inline-ico">${svgIcon('warn', 13)}<span>检测到该球${escapeHtml(profile.trapInfo.reason)}，建议勾选上方“层级突破”以自由压过外部球。</span></div>`
                            : ''
                    }

                    <div class="jier-muted" style="margin-top:4px;font-size:11px;">
                        指纹路径：<code>${escapeHtml(
                            profile.fingerprint?.inShadow
                                ? `${profile.fingerprint.shadowHostSelector || '(shadow-host)'} ::shadow > ${profile.fingerprint.innerSelector || profile.fingerprint.tag}`
                                : profile.fingerprint?.stableSelector || '无固定选择器（多维特征匹配）',
                        )}</code>
                    </div>
                </div>
            </div>

            <div class="jier-editor-footer">
                <div class="jier-footer-left">
                    <button type="button" class="jier-btn" data-action="release-free" data-ball-id="${escapeHtml(ballId)}" title="彻底移出列表、还原原貌且不拉黑；下次点一键拾取全部或点选单个即可重新纳管">${svgIcon('free', 13)}<span>归于自由（退回未拾取）</span></button>
                    <button type="button" class="jier-btn jier-btn-danger" data-action="ignore-ball" data-ball-id="${escapeHtml(ballId)}" title="移出列表并永久拉黑，一键拾取全部也会永远跳过">${svgIcon('ban', 13)}<span>永久拉黑</span></button>
                </div>
                <button type="button" class="jier-btn jier-btn-primary" data-action="editor-save" data-ball-id="${escapeHtml(ballId)}">${svgIcon('save', 14)}<span>保存并应用</span></button>
            </div>
        `;
    }

    /**
     * Tab 4：外观与快捷形态、全局设置、社区规则、黑名单与紧急自救
     */
    _renderSettingsTab(entries) {
        const g = this.storage.state.global;
        const devLayout = this.storage.getDeviceLayout();
        const otherDev = this.storage.currentDevice === 'mobile' ? 'desktop' : 'mobile';
        const otherDevLabel = otherDev === 'mobile' ? '移动端' : '桌面端';
        const quickMode = g.quickMode || 'small-wheel';
        const theme = g.theme || 'fairy';
        const quickScope = g.quickScope || 'all';

        const onlineIds = new Set(entries.map((e) => e.ballId));
        const offlineProfiles = Object.values(this.storage.state.profiles).filter((p) => !onlineIds.has(p.id));
        const ignoredList = this.storage.state.ignored || [];

        return `
            <div class="jier-form-grid">
                <div class="jier-card">
                    <div class="jier-card-title jier-inline-ico">${svgIcon('palette', 14)}<span>外观与快捷形态</span></div>

                    <div class="jier-field">
                        <span>点击小鸡展开形态（也可右键小鸡秒切）</span>
                        <div class="jier-seg">
                            <button type="button" class="jier-seg-btn ${quickMode === 'small-wheel' ? 'is-on' : ''}" data-action="set-quick-mode" data-val="small-wheel">${svgIcon('smallWheel', 12)}<span>小轮盘</span></button>
                            <button type="button" class="jier-seg-btn ${quickMode === 'big-wheel' ? 'is-on' : ''}" data-action="set-quick-mode" data-val="big-wheel">${svgIcon('bigWheel', 12)}<span>大轮盘</span></button>
                            <button type="button" class="jier-seg-btn ${quickMode === 'table' ? 'is-on' : ''}" data-action="set-quick-mode" data-val="table">${svgIcon('table', 12)}<span>表格式</span></button>
                        </div>
                    </div>

                    <div class="jier-field">
                        <span>界面皮肤（轮盘、卡片与控制台同步切换）</span>
                        <div class="jier-seg">
                            <button type="button" class="jier-seg-btn ${theme === 'fairy' ? 'is-on' : ''}" data-action="set-theme" data-val="fairy">暗黑手绘</button>
                            <button type="button" class="jier-seg-btn ${theme === 'glass' ? 'is-on' : ''}" data-action="set-theme" data-val="glass">毛玻璃</button>
                            <button type="button" class="jier-seg-btn ${theme === 'host' ? 'is-on' : ''}" data-action="set-theme" data-val="host">跟随酒馆</button>
                            <button type="button" class="jier-seg-btn ${theme === 'paper' ? 'is-on' : ''}" data-action="set-theme" data-val="paper">暖白手账</button>
                        </div>
                    </div>

                    <div class="jier-field">
                        <span>轮盘 / 快捷卡片显示范围</span>
                        <div class="jier-seg">
                            <button type="button" class="jier-seg-btn ${quickScope === 'all' ? 'is-on' : ''}" data-action="set-quick-scope" data-val="all">全部在线受控</button>
                            <button type="button" class="jier-seg-btn ${quickScope === 'dock' ? 'is-on' : ''}" data-action="set-quick-scope" data-val="dock">仅已收纳</button>
                        </div>
                    </div>

                    <label class="jier-check-row">
                        <input type="checkbox" id="jier-set-frameless" ${g.chickFrameless !== false ? 'checked' : ''} />
                        <span>纯鸟无框透明贴纸（关闭则恢复经典圆框）</span>
                    </label>
                    <label class="jier-check-row">
                        <input type="checkbox" id="jier-set-wheel-bg" ${g.wheelBackdrop ? 'checked' : ''} />
                        <span>显示轮盘底盘背景与细轨道线（关闭为纯悬浮无背景）</span>
                    </label>
                    <label class="jier-check-row">
                        <input type="checkbox" id="jier-set-chick-badge" ${g.showChickBadge ? 'checked' : ''} />
                        <span>显示小鸡右上角收纳数标（默认隐藏保持纯鸟）</span>
                    </label>
                    <label class="jier-check-row">
                        <input type="checkbox" id="jier-set-clean-titles" ${g.cleanTitles !== false ? 'checked' : ''} />
                        <span>自动精简冗长括号提示标题（悬停仍可见完整原名）</span>
                    </label>
                </div>

                <div class="jier-card" id="jier-self-card">
                    <div class="jier-card-title jier-inline-ico">${svgIcon('gear', 14)}<span>吉尔母球自身管理（当前：${this.storage.currentDevice === 'mobile' ? '移动端' : '桌面端'}）</span></div>
                    <label class="jier-check-row">
                        <input type="checkbox" id="jier-set-enabled" ${g.enabled ? 'checked' : ''} />
                        <span><b>启用吉尔总控中心</b>（关闭后所有悬浮球立即无痕还原）</span>
                    </label>

                    <div class="jier-field">
                        <span>桌面总入口形态</span>
                        <div class="jier-seg">
                            <button type="button" class="jier-seg-btn ${devLayout.launcherMode === 'ball' ? 'is-on' : ''}" data-action="set-launcher-mode" data-val="ball">浮动母球</button>
                            <button type="button" class="jier-seg-btn ${devLayout.launcherMode === 'edge' ? 'is-on' : ''}" data-action="set-launcher-mode" data-val="edge">${svgIcon('edgeBar', 12)}<span>贴边条</span></button>
                            <button type="button" class="jier-seg-btn ${devLayout.launcherMode === 'wand' ? 'is-on' : ''}" data-action="set-launcher-mode" data-val="wand">${svgIcon('wand', 12)}<span>仅魔棒</span></button>
                        </div>
                    </div>

                    <div class="jier-field">
                        <span>自定义吉尔母球图标（自动压缩 ≤ 128px，不占配置空间）</span>
                        <div class="jier-launcher-icon-row">
                            <span class="jier-launcher-icon-preview ${g.chickFrameless !== false ? 'is-frameless' : ''}">${this._renderLauncherIconHtml()}</span>
                            <div class="jier-launcher-icon-controls">
                                <div class="jier-btn-wrap">
                                    <label class="jier-btn jier-btn-sm">
                                        ${svgIcon('upload', 13)}<span>上传本地图片</span>
                                        <input type="file" id="jier-set-licon-file" accept="image/*" hidden />
                                    </label>
                                    <button type="button" class="jier-btn jier-btn-sm" data-action="reset-launcher-icon">恢复默认小鸡</button>
                                </div>
                                <div class="jier-row-inline">
                                    <input type="text" class="jier-input jier-input-sm" id="jier-set-licon-url" placeholder="或填入外链图片 URL（https://...）" value="${g.launcherIcon?.type === 'url' ? escapeHtml(g.launcherIcon.value || '') : ''}" />
                                    <button type="button" class="jier-btn jier-btn-sm" data-action="apply-launcher-url">应用</button>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div class="jier-field">
                        <span>吉尔母球层级带（低层可给酒馆设置抽屉让路）</span>
                        <div class="jier-seg">
                            <button type="button" class="jier-seg-btn ${(devLayout.launcherLayerBand || 'top') === 'low' ? 'is-on' : ''}" data-action="set-launcher-band-btn" data-val="low">低层让路</button>
                            <button type="button" class="jier-seg-btn ${(devLayout.launcherLayerBand || 'top') === 'mid' ? 'is-on' : ''}" data-action="set-launcher-band-btn" data-val="mid">工作层</button>
                            <button type="button" class="jier-seg-btn ${(devLayout.launcherLayerBand || 'top') === 'top' ? 'is-on' : ''}" data-action="set-launcher-band-btn" data-val="top">最高置顶</button>
                        </div>
                    </div>

                    <div class="jier-field">
                        <span>母球大小：<b id="jier-set-lsize-val">${devLayout.launcherSize || 54}px</b></span>
                        <input type="range" id="jier-set-lsize" min="36" max="76" step="2" value="${devLayout.launcherSize || 54}" />
                    </div>

                    <div class="jier-field">
                        <span>常驻透明度：<b id="jier-set-lop-val">${Math.round((Number(devLayout.launcherOpacity) ?? 0.96) * 100)}%</b></span>
                        <input type="range" id="jier-set-lop" min="25" max="100" step="5" value="${Math.round((Number(devLayout.launcherOpacity) ?? 0.96) * 100)}" />
                    </div>

                    <label class="jier-check-row">
                        <input type="checkbox" id="jier-set-lfade" ${devLayout.launcherEdgeIdleFade ? 'checked' : ''} />
                        <span>闲置时柔和半透明（悬停 / 轻触恢复）</span>
                    </label>
                    ${
                        devLayout.launcherEdgeIdleFade
                            ? `<div class="jier-field jier-sub-field">
                                    <span>闲置透明度：<b id="jier-set-lidle-op-val">${Math.round((Number(devLayout.launcherIdleOpacity) || 0.65) * 100)}%</b></span>
                                    <input type="range" id="jier-set-lidle-op" min="15" max="95" step="5" value="${Math.round((Number(devLayout.launcherIdleOpacity) || 0.65) * 100)}" />
                               </div>`
                            : ''
                    }

                    <label class="jier-check-row">
                        <input type="checkbox" id="jier-set-lshrink" ${devLayout.launcherIdleShrink ? 'checked' : ''} />
                        <span>闲置时自动缩小（悬停 / 轻触恢复 100%）</span>
                    </label>
                    ${
                        devLayout.launcherIdleShrink
                            ? `<div class="jier-field jier-sub-field">
                                    <span>闲置缩放倍率：<b id="jier-set-lidle-sc-val">${Math.round((Number(devLayout.launcherIdleScale) || 0.72) * 100)}%</b></span>
                                    <input type="range" id="jier-set-lidle-sc" min="45" max="95" step="5" value="${Math.round((Number(devLayout.launcherIdleScale) || 0.72) * 100)}" />
                               </div>`
                            : ''
                    }

                    <div class="jier-field" style="margin-top:6px;">
                        <span>母球停靠与自动贴边（与普通悬浮球一视同仁）</span>
                        <div class="jier-seg">
                            <button type="button" class="jier-seg-btn ${(devLayout.launcherDockMode || 'native') === 'native' ? 'is-on' : ''}" data-action="set-launcher-dock-mode" data-val="native" title="默认手感：靠近左右边缘自动吸附，停中间自由保留">默认近边吸附</button>
                            <button type="button" class="jier-seg-btn ${devLayout.launcherDockMode === 'free' ? 'is-on' : ''}" data-action="set-launcher-dock-mode" data-val="free" title="彻底自由停放：拖哪停哪，绝不自动吸边">自由停放</button>
                            <button type="button" class="jier-seg-btn ${devLayout.launcherDockMode === 'snap' ? 'is-on' : ''}" data-action="set-launcher-dock-mode" data-val="snap" title="强制自动贴边：拖动松手一律自动吸到左/右边缘">自动贴边</button>
                        </div>
                    </div>
                    <label class="jier-check-row">
                        <input type="checkbox" id="jier-set-ltuck" ${devLayout.launcherEdgeTuck ? 'checked' : ''} />
                        <span>开启贴边半埋（靠左/右屏边闲置自动藏入一半，悬停或手机首触先探出防误触）</span>
                    </label>
                </div>

                <div class="jier-card">
                    <div class="jier-card-title">新悬浮球发现策略与性能优化</div>
                    <div class="jier-field">
                        <span>自动发现新悬浮球时的默认动作</span>
                        <select class="jier-select" id="jier-set-policy">
                            <option value="auto_dock" ${g.discoveryPolicy === 'auto_dock' ? 'selected' : ''}>全接管并自动收纳进聚合（推荐默认）</option>
                            <option value="mark_new" ${g.discoveryPolicy === 'mark_new' ? 'selected' : ''}>保持原样并标为“新发现”（手动确认）</option>
                            <option value="auto_desktop" ${g.discoveryPolicy === 'auto_desktop' ? 'selected' : ''}>自动纳管并留在桌面（不主动隐藏）</option>
                        </select>
                    </div>

                    <label class="jier-check-row">
                        <input type="checkbox" id="jier-set-gpu" ${g.reduceHiddenGpu ? 'checked' : ''} />
                        <span>隐藏/收纳时暂停原球动画与毛玻璃（减轻手机端滑动掉帧）</span>
                    </label>

                    <div class="jier-field">
                        <span>双端分套断点宽度（≤ 此宽度自动切换移动端配置）</span>
                        <div class="jier-row-inline">
                            <input type="number" class="jier-num-input" id="jier-set-bp" min="480" max="1280" value="${g.mobileBreakpoint || 768}" />
                            <span class="jier-muted">px</span>
                            <button type="button" class="jier-btn jier-btn-sm" data-action="copy-layout-other">将当前端布局复制到${otherDevLabel}</button>
                        </div>
                    </div>
                </div>

                <div class="jier-card">
                    <div class="jier-card-title">社区规则、离线记忆与紧急自救</div>
                    <div class="jier-muted" style="margin-bottom:4px;">
                        社区规则包仅导出识别特征与触发参数，不含个人布局与上传图标（当前已导入 <b>${(this.storage.state.customRules || []).length}</b> 条）。
                    </div>
                    <div class="jier-btn-wrap">
                        <button type="button" class="jier-btn jier-btn-sm" data-action="export-rules">${svgIcon('upload', 13)}<span>导出规则</span></button>
                        <label class="jier-btn jier-btn-sm">
                            ${svgIcon('download', 13)}<span>导入规则</span>
                            <input type="file" id="jier-import-rules-file" accept=".json,application/json" hidden />
                        </label>
                        <button type="button" class="jier-btn jier-btn-sm" data-action="export-backup">${svgIcon('save', 13)}<span>导出备份</span></button>
                        <label class="jier-btn jier-btn-sm">
                            ${svgIcon('download', 13)}<span>恢复备份</span>
                            <input type="file" id="jier-import-backup-file" accept=".json,application/json" hidden />
                        </label>
                    </div>

                    <details class="jier-collapse">
                        <summary><span class="jier-inline-ico">${svgIcon('moon', 13)}<span>离线历史档案 (${offlineProfiles.length})</span></span></summary>
                        ${
                            offlineProfiles.length === 0
                                ? `<div class="jier-muted" style="padding:6px 0;">暂无离线档案</div>`
                                : `<div class="jier-offline-list">
                                        ${offlineProfiles
                                            .map(
                                                (p) =>
                                                    `<div class="jier-offline-row">
                                                        <span>${escapeHtml(this._displayName(p.name))}</span>
                                                        <button type="button" class="jier-micro-btn" data-action="delete-profile" data-ball-id="${escapeHtml(p.id)}" title="删除此离线记忆">${svgIcon('close', 11)}</button>
                                                     </div>`,
                                            )
                                            .join('')}
                                   </div>
                                   <button type="button" class="jier-btn jier-btn-sm" style="margin-top:6px;" data-action="prune-offline">${svgIcon('trash', 13)}<span>一键清理全部离线记录</span></button>`
                        }
                    </details>

                    <details class="jier-collapse" style="margin-top:6px;">
                        <summary><span class="jier-inline-ico">${svgIcon('ban', 13)}<span>永久忽略黑名单 (${ignoredList.length})</span></span></summary>
                        ${
                            ignoredList.length === 0
                                ? `<div class="jier-muted" style="padding:6px 0;">暂无忽略项</div>`
                                : `<div class="jier-offline-list">
                                        ${ignoredList
                                            .map(
                                                (item) =>
                                                    `<div class="jier-offline-row">
                                                        <span>${escapeHtml(item.label || item.key)}</span>
                                                        <button type="button" class="jier-btn jier-btn-xs" data-action="unignore" data-key="${escapeHtml(item.key)}">恢复探测</button>
                                                     </div>`,
                                            )
                                            .join('')}
                                   </div>`
                        }
                    </details>

                    <div class="jier-emergency-box">
                        <button type="button" class="jier-btn jier-btn-danger" data-action="emergency-reset">${svgIcon('reset', 14)}<span>一键紧急还原全部悬浮球</span></button>
                        <div class="jier-muted" style="font-size:11px;margin-top:4px;">也可在输入框输入 <code>/jierhub reset</code> 随时紧急自救</div>
                    </div>
                </div>
            </div>
        `;
    }

    _mountReparentSlots(entries) {
        for (const { ballId, profile } of entries) {
            if (profile.advanced?.triggerMode !== 'reparent') continue;
            const slot = this.modal.querySelector(`[data-reparent-ball="${CSS.escape(ballId)}"]`);
            if (slot) {
                this.actionBridge.borrowForReparentSlot(ballId, slot);
            }
        }
    }

    _bindPanelEvents() {
        this.modal.onclick = (e) => {
            const tabBtn = e.target.closest('[data-tab]');
            if (tabBtn) {
                this.activeTab = tabBtn.getAttribute('data-tab');
                this.editingBallId = null;
                this.render();
                return;
            }

            const btn = e.target.closest('[data-action]');
            if (!btn) return;
            const action = btn.getAttribute('data-action');
            const ballId = btn.getAttribute('data-ball-id');

            switch (action) {
                case 'close':
                    this.close();
                    break;
                case 'recenter-panel':
                    this.recenter({ openIfClosed: false });
                    break;
                case 'pick-all': {
                    const res = this.detector.deepScanAndPickAll();
                    this.onFullRefresh?.();
                    const ignHint =
                        res.skippedIgnored > 0
                            ? `；另有 ${res.skippedIgnored} 个在黑名单中已跳过（${res.skippedIgnoredLabels.slice(0, 3).join('、')}），可在“设置与外观”里恢复探测`
                            : '';
                    if (res.newlyFound > 0) {
                        this.host.notify(`深度扫描完成：新拾取 ${res.newlyFound} 个悬浮球（当前在线共 ${res.totalOnline} 个${ignHint}）`, 'success');
                    } else {
                        this.host.notify(`深度扫描完成：未发现新的遗漏悬浮球（当前已纳管 ${res.totalOnline} 个${ignHint}）`, res.skippedIgnored > 0 ? 'warning' : 'info');
                    }
                    this.render();
                    break;
                }
                case 'dock-all':
                    this.dockAllOnline();
                    this.render();
                    break;
                case 'release-all':
                    this.releaseAllToDesktop();
                    this.render();
                    break;
                case 'pick-ball':
                    this.close();
                    this.detector.startElementPicker({
                        onPicked: (pickedId) => {
                            this.onFullRefresh?.();
                            this.host.notify(`已成功拾取并纳管“${this.storage.state.profiles[pickedId]?.name || '悬浮球'}”`, 'success');
                            this.open('layers', pickedId);
                        },
                        onCancel: () => {
                            this.open();
                        },
                    });
                    break;
                case 'arrange-now': {
                    const count = this.autoArranger.arrangeDesktopBalls();
                    this.onFullRefresh?.();
                    this.host.notify(count > 0 ? `已将 ${count} 个桌面悬浮球（含吉尔母球）按图层顺序沿边排布` : '当前桌面没有可排布的悬浮球', 'info');
                    this.render();
                    break;
                }
                case 'arrange-side': {
                    const side = this.modal.querySelector('#jier-arrange-side')?.value || 'right';
                    const count = this.autoArranger.arrangeDesktopBalls(side);
                    this.onFullRefresh?.();
                    this.host.notify(count > 0 ? `已沿${side === 'left' ? '左侧' : '右侧'}整齐排布 ${count} 个球（含吉尔母球）` : '当前没有可排布的桌面球', 'info');
                    this.render();
                    break;
                }
                case 'clear-pos': {
                    this.autoArranger.clearCustomPositions();
                    this.onFullRefresh?.();
                    this.host.notify('已解除沿边排布，恢复各球原生坐标', 'info');
                    this.render();
                    break;
                }
                case 'unify-size': {
                    const px = Number(this.modal.querySelector('#jier-unify-px')?.value) || 44;
                    const count = this.styleEngine.unifyDesktopSizes(px);
                    this.onFullRefresh?.();
                    this.host.notify(count > 0 ? `已将 ${count} 个桌面球（含吉尔母球）统一至约 ${px}px` : '当前没有可缩放的桌面球', 'success');
                    this.render();
                    break;
                }
                case 'trigger-ball':
                    if (ballId) {
                        if (this.storage.state.profiles[ballId]) {
                            this.storage.state.profiles[ballId].isNew = false;
                        }
                        // 自动收起顶层控制台遮罩，防止目标插件的弹窗被遮挡在控制台背后
                        this.close();
                        this.actionBridge.triggerBall(ballId);
                    }
                    break;
                case 'open-drawer-by-title': {
                    const title = btn.getAttribute('data-drawer-title');
                    if (title) {
                        this.close();
                        this.host.openExtensionDrawer([title]);
                    }
                    break;
                }
                case 'trigger-wand-item': {
                    const idx = Number(btn.getAttribute('data-wand-index'));
                    const items = this.host.listWandMenuItems();
                    if (items[idx]?.element) {
                        this.close();
                        items[idx].element.click();
                    }
                    break;
                }
                case 'edit-ball':
                    if (ballId) {
                        if (this.storage.state.profiles[ballId]) {
                            this.storage.state.profiles[ballId].isNew = false;
                        }
                        this.editingBallId = ballId;
                        this.render();
                    }
                    break;
                case 'editor-back':
                    this.editingBallId = null;
                    this.render();
                    break;
                case 'release-free':
                    if (ballId) {
                        const name = this.storage.state.profiles[ballId]?.name || '该悬浮球';
                        this.actionBridge.restoreElevation(ballId);
                        const el = this.detector.onlineMap.get(ballId);
                        if (el) this.styleEngine._syncDesktopIconOverlay(el, null, false);
                        this.detector.releaseBallToFree(ballId);
                        if (this.editingBallId === ballId) this.editingBallId = null;
                        this.onFullRefresh?.();
                        this.host.notify(`“${this._displayName(name)}”已归于自由（退回未拾取态、未拉黑，点“一键拾取全部”或“点选单个”可随时收回）`, 'info');
                        this.render();
                    }
                    break;
                case 'ignore-ball':
                    if (ballId) {
                        this.actionBridge.restoreElevation(ballId);
                        const el = this.detector.onlineMap.get(ballId);
                        if (el) this.styleEngine._syncDesktopIconOverlay(el, null, false);
                        this.detector.ignoreBall(ballId);
                        if (this.editingBallId === ballId) this.editingBallId = null;
                        this.onFullRefresh?.();
                        this.host.notify('已将该元素移出管理并加入永久黑名单（一键拾取全部也会跳过）', 'info');
                        this.render();
                    }
                    break;
                case 'delete-profile':
                    if (ballId) {
                        this.actionBridge.restoreElevation(ballId);
                        const el = this.detector.onlineMap.get(ballId);
                        if (el) el.removeAttribute('data-jier-ball-id');
                        this.detector.onlineMap.delete(ballId);
                        this.storage.removeProfile(ballId);
                        if (this.editingBallId === ballId) this.editingBallId = null;
                        this.onFullRefresh?.();
                        this.render();
                    }
                    break;
                case 'set-dock-filter': {
                    const val = btn.getAttribute('data-val');
                    if (val && ['all', 'dock', 'desktop'].includes(val)) {
                        this.dockFilter = val;
                        this.render();
                    }
                    break;
                }
                case 'set-placement': {
                    const val = btn.getAttribute('data-val');
                    if (ballId && val) {
                        const prevPlacement = this.storage.getItemLayout(ballId)?.placement;
                        if (this.storage.state.profiles[ballId]) {
                            this.storage.state.profiles[ballId].isNew = false;
                        }
                        if (prevPlacement !== val) {
                            this.storage.updateItemLayout(ballId, { placement: val });
                            this.onFullRefresh?.();
                            const label = this._displayName(this.storage.state.profiles[ballId]?.name);
                            if (val === 'desktop') {
                                this.host.notify(`已将“${label}”单个放回桌面`, 'info');
                            } else if (val === 'dock') {
                                this.host.notify(`已将“${label}”单独收进聚合入口`, 'info');
                            }
                            this.render();
                        }
                    }
                    break;
                }
                case 'toggle-elevate':
                    if (ballId) {
                        const cur = Boolean(this.storage.state.profiles[ballId]?.advanced?.elevateLayer);
                        this.storage.updateProfile(ballId, { advanced: { elevateLayer: !cur } });
                        this.onFullRefresh?.();
                        this.host.notify(!cur ? '已开启“层级突破”（优先无损外壳代理，保留原样式）' : '已关闭“层级突破”并无痕还原', 'success');
                        this.render();
                    }
                    break;
                case 'move-layer': {
                    const dir = btn.getAttribute('data-dir');
                    this._moveLayerStep(ballId, dir);
                    break;
                }
                case 'ed-placement': {
                    const val = btn.getAttribute('data-val');
                    if (this.editingBallId && val) {
                        this.storage.updateItemLayout(this.editingBallId, { placement: val });
                        this.onFullRefresh?.();
                        this.render();
                    }
                    break;
                }
                case 'ed-scale-preset': {
                    const pct = Number(btn.getAttribute('data-val')) || 100;
                    const range = this.modal.querySelector('#jier-ed-scale');
                    const readout = this.modal.querySelector('#jier-ed-scale-readout');
                    if (range) range.value = String(pct);
                    if (readout) readout.textContent = `${pct}%`;
                    if (this.editingBallId) {
                        this.storage.updateItemLayout(this.editingBallId, { scale: Number((pct / 100).toFixed(2)) });
                        this.onFullRefresh?.();
                    }
                    break;
                }
                case 'ed-pick-emoji': {
                    const em = btn.getAttribute('data-val');
                    const input = this.modal.querySelector('#jier-ed-icon-val');
                    if (input && em) input.value = em;
                    if (this.editingBallId && em) {
                        const curIcon = this.storage.state.profiles[this.editingBallId]?.icon || {};
                        // 主动选用新图标时自动取消「桌面保留原视觉」，让桌面悬浮球立即同步换图
                        this.storage.updateProfile(this.editingBallId, {
                            icon: { ...curIcon, type: 'emoji', value: em },
                            advanced: { preserveOriginalVisual: false },
                        });
                        this.onFullRefresh?.();
                        this.render();
                    }
                    break;
                }
                case 'editor-save':
                    this._saveEditorForm(ballId);
                    break;
                case 'set-quick-mode': {
                    const val = btn.getAttribute('data-val');
                    if (val) {
                        this.storage.state.global.quickMode = val;
                        this.storage.save('quick-mode');
                        this.onFullRefresh?.();
                        this.render();
                    }
                    break;
                }
                case 'set-theme': {
                    const val = btn.getAttribute('data-val');
                    if (val) {
                        this.storage.state.global.theme = val;
                        this.storage.save('theme');
                        this.onFullRefresh?.();
                        this.render();
                    }
                    break;
                }
                case 'set-quick-scope': {
                    const val = btn.getAttribute('data-val');
                    if (val) {
                        this.storage.state.global.quickScope = val;
                        this.storage.save('quick-scope');
                        this.onFullRefresh?.();
                        this.render();
                    }
                    break;
                }
                case 'set-launcher-mode': {
                    const val = btn.getAttribute('data-val');
                    if (val) {
                        this.storage.getDeviceLayout().launcherMode = val;
                        this.storage.save('launcher-mode');
                        this.onFullRefresh?.();
                        this.render();
                    }
                    break;
                }
                case 'set-launcher-band-btn': {
                    const val = btn.getAttribute('data-val');
                    if (val && ['low', 'mid', 'top'].includes(val)) {
                        this.storage.getDeviceLayout().launcherLayerBand = val;
                        this.storage.save('launcher-band');
                        this.onFullRefresh?.();
                        this.render();
                    }
                    break;
                }
                case 'set-launcher-dock-mode': {
                    const val = btn.getAttribute('data-val');
                    if (val && ['native', 'free', 'snap'].includes(val)) {
                        const launcher = this.getLauncher?.();
                        if (launcher) {
                            launcher.applyDockConfig({ dockMode: val });
                        } else {
                            this.storage.getDeviceLayout().launcherDockMode = val;
                            if (val === 'native') this.storage.getDeviceLayout().launcherEdgeTuck = false;
                            this.storage.save('launcher-dock-config');
                        }
                        this.onFullRefresh?.();
                        this.render();
                    }
                    break;
                }
                case 'ed-set-dock-mode': {
                    const val = btn.getAttribute('data-val');
                    if (this.editingBallId && val && ['native', 'free', 'snap'].includes(val)) {
                        this.styleEngine.applyBallDockConfig(this.editingBallId, { dockMode: val });
                        this.onFullRefresh?.();
                        this.render();
                    }
                    break;
                }
                case 'batch-dock-mode': {
                    const val = btn.getAttribute('data-val');
                    if (!val || !['native', 'free', 'snap'].includes(val)) break;
                    const devLayout = this.storage.getDeviceLayout();
                    let count = 0;
                    const launcher = this.getLauncher?.();
                    if ((devLayout.launcherMode || 'ball') === 'ball') {
                        if (launcher) launcher.applyDockConfig({ dockMode: val, silentSave: true });
                        else {
                            devLayout.launcherDockMode = val;
                            if (val === 'native') devLayout.launcherEdgeTuck = false;
                        }
                        count++;
                    }
                    for (const bid of this.detector.onlineMap.keys()) {
                        const it = devLayout.items[bid];
                        if (!it || it.placement !== 'desktop') continue;
                        this.styleEngine.applyBallDockConfig(bid, { dockMode: val, silentSave: true });
                        count++;
                    }
                    this.storage.save('batch-dock-mode');
                    this.onFullRefresh?.();
                    this.render();
                    const labelMap = { snap: '自动贴边', free: '自由停放', native: '原插件默认状态' };
                    this.host.notify(`已为全部 ${count} 个桌面球（含吉尔母球）设为「${labelMap[val]}」`, 'success');
                    break;
                }
                case 'batch-edge-tuck': {
                    const turnOn = btn.getAttribute('data-val') === 'on';
                    const devLayout = this.storage.getDeviceLayout();
                    let count = 0;
                    const launcher = this.getLauncher?.();
                    if ((devLayout.launcherMode || 'ball') === 'ball') {
                        if (launcher) {
                            launcher.applyDockConfig(
                                turnOn
                                    ? { dockMode: 'snap', edgeTuck: true, silentSave: true }
                                    : { edgeTuck: false, silentSave: true },
                            );
                        } else {
                            if (turnOn) devLayout.launcherDockMode = 'snap';
                            devLayout.launcherEdgeTuck = turnOn;
                        }
                        count++;
                    }
                    for (const bid of this.detector.onlineMap.keys()) {
                        const it = devLayout.items[bid];
                        if (!it || it.placement !== 'desktop') continue;
                        if (turnOn) {
                            // 一键全开贴边半埋：若原本不在贴边位则同步开启自动贴边，立即吸边并随后半埋
                            this.styleEngine.applyBallDockConfig(bid, { dockMode: 'snap', edgeTuck: true, silentSave: true });
                        } else {
                            // 一键全关贴边半埋：若原处于 native（含自带贴边半埋的悬浮球），切为 free 原地锁住彻底关闭原插件半埋
                            const nextMode = (it.dockMode || 'native') === 'native' ? 'free' : it.dockMode;
                            this.styleEngine.applyBallDockConfig(bid, { dockMode: nextMode, edgeTuck: false, silentSave: true });
                        }
                        count++;
                    }
                    this.storage.save('batch-edge-tuck');
                    this.onFullRefresh?.();
                    this.render();
                    this.host.notify(
                        turnOn
                            ? `已为全部 ${count} 个桌面球（含吉尔母球）一键开启自动贴边与贴边半埋`
                            : `已为全部 ${count} 个桌面球（含吉尔母球）一键关闭贴边半埋`,
                        'success',
                    );
                    break;
                }
                case 'edit-launcher': {
                    this.activeTab = 'settings';
                    this.editingBallId = null;
                    this.render();
                    requestAnimationFrame(() => {
                        const card = this.modal?.querySelector('#jier-self-card');
                        if (card) {
                            card.scrollIntoView({ behavior: 'smooth', block: 'center' });
                            card.classList.add('jier-card-flash');
                            setTimeout(() => card.classList.remove('jier-card-flash'), 900);
                        }
                    });
                    break;
                }
                case 'reset-launcher-icon': {
                    const oldId = this.storage.state.global.launcherIcon?.type === 'upload'
                        ? this.storage.state.global.launcherIcon.value
                        : null;
                    this.storage.state.global.launcherIcon = { type: 'default', value: '' };
                    this.storage.save('launcher-icon');
                    if (oldId) this.storage.icons.remove(oldId);
                    this.onFullRefresh?.();
                    this.host.notify('已恢复吉尔默认小鸡图标', 'info');
                    this.render();
                    break;
                }
                case 'apply-launcher-url': {
                    const url = (this.modal.querySelector('#jier-set-licon-url')?.value || '').trim();
                    if (!url) {
                        this.host.notify('请先填写有效的图片 URL', 'warning');
                        break;
                    }
                    this.storage.state.global.launcherIcon = { type: 'url', value: url };
                    this.storage.save('launcher-icon');
                    this.onFullRefresh?.();
                    this.host.notify('已更新吉尔母球外链图标', 'success');
                    this.render();
                    break;
                }
                case 'copy-layout-other': {
                    const cur = this.storage.currentDevice;
                    const other = cur === 'mobile' ? 'desktop' : 'mobile';
                    this.storage.state.layouts[other] = JSON.parse(JSON.stringify(this.storage.state.layouts[cur]));
                    this.storage.save('copy-layout');
                    this.host.notify(`已将当前布局复制到${other === 'mobile' ? '移动端' : '桌面端'}`, 'success');
                    break;
                }
                case 'export-rules':
                    downloadJsonFile(`jier-hub-rules-${Date.now()}.json`, this.storage.exportRulePack());
                    this.host.notify('已导出社区适配规则包 JSON', 'success');
                    break;
                case 'export-backup':
                    downloadJsonFile(`jier-hub-backup-${Date.now()}.json`, this.storage.exportFullBackup());
                    this.host.notify('已导出完整个人备份 JSON', 'success');
                    break;
                case 'prune-offline': {
                    const removed = this.storage.pruneOfflineProfiles(new Set(this.detector.onlineMap.keys()));
                    this.host.notify(`已清理 ${removed} 条离线历史档案`, 'info');
                    this.render();
                    break;
                }
                case 'unignore': {
                    const key = btn.getAttribute('data-key');
                    if (key) {
                        this.storage.removeIgnored(key);
                        this.detector.scanNow({ immediateForNew: true });
                        this.onFullRefresh?.();
                        this.host.notify('已恢复探测该元素', 'info');
                        this.render();
                    }
                    break;
                }
                case 'emergency-reset':
                    this.onEmergencyReset?.();
                    this.render();
                    break;
            }
        };

        this.modal.oncontextmenu = (e) => {
            const trigger = e.target.closest('[data-action="trigger-ball"]');
            if (!trigger) return;
            const ballId = trigger.getAttribute('data-ball-id');
            if (ballId) {
                e.preventDefault();
                this.actionBridge.triggerContextMenu(ballId);
                this.host.notify('已向原悬浮球透传右键事件', 'info');
            }
        };

        this.modal.oninput = (e) => {
            const t = e.target;
            if (t.matches('[data-action="quick-scale"]')) {
                const ballId = t.getAttribute('data-ball-id');
                const pct = Number(t.value) || 100;
                const valEl = t.parentElement?.querySelector('.jier-scale-val');
                if (valEl) valEl.textContent = `${pct}%`;
                this.storage.updateItemLayout(ballId, { scale: Number((pct / 100).toFixed(2)) });
                this.onFullRefresh?.();
                return;
            }
            if (t.id === 'jier-ed-scale' && this.editingBallId) {
                const pct = Number(t.value) || 100;
                const ro = this.modal.querySelector('#jier-ed-scale-readout');
                if (ro) ro.textContent = `${pct}%`;
                this.storage.updateItemLayout(this.editingBallId, { scale: Number((pct / 100).toFixed(2)) });
                this.onFullRefresh?.();
            } else if (t.id === 'jier-ed-idle-op' && this.editingBallId) {
                const pct = Number(t.value) || 35;
                const ro = this.modal.querySelector('#jier-ed-idle-op-readout');
                if (ro) ro.textContent = `${pct}%`;
                this.storage.updateItemLayout(this.editingBallId, { idleOpacity: Number((pct / 100).toFixed(2)) });
                this.onFullRefresh?.();
            } else if (t.id === 'jier-ed-idle-sc' && this.editingBallId) {
                const pct = Number(t.value) || 65;
                const ro = this.modal.querySelector('#jier-ed-idle-sc-readout');
                if (ro) ro.textContent = `${pct}%`;
                this.storage.updateItemLayout(this.editingBallId, { idleScale: Number((pct / 100).toFixed(2)) });
                this.onFullRefresh?.();
            } else if (t.matches('[data-action="quick-launcher-size"]')) {
                const sz = Number(t.value) || 54;
                const valEl = t.parentElement?.querySelector('.jier-scale-val');
                if (valEl) valEl.textContent = `${sz}px`;
                this.storage.getDeviceLayout().launcherSize = sz;
                this.storage.save('launcher-size');
                this.onFullRefresh?.();
            } else if (t.id === 'jier-set-lsize') {
                const sz = Number(t.value) || 54;
                const ro = this.modal.querySelector('#jier-set-lsize-val');
                if (ro) ro.textContent = `${sz}px`;
                this.storage.getDeviceLayout().launcherSize = sz;
                this.storage.save('launcher-size');
                this.onFullRefresh?.();
            } else if (t.id === 'jier-set-lop') {
                const pct = Number(t.value) || 96;
                const ro = this.modal.querySelector('#jier-set-lop-val');
                if (ro) ro.textContent = `${pct}%`;
                this.storage.getDeviceLayout().launcherOpacity = Number((pct / 100).toFixed(2));
                this.storage.save('launcher-opacity');
                this.onFullRefresh?.();
            } else if (t.id === 'jier-set-lidle-op') {
                const pct = Number(t.value) || 65;
                const ro = this.modal.querySelector('#jier-set-lidle-op-val');
                if (ro) ro.textContent = `${pct}%`;
                this.storage.getDeviceLayout().launcherIdleOpacity = Number((pct / 100).toFixed(2));
                this.storage.save('launcher-idle-opacity');
                this.onFullRefresh?.();
            } else if (t.id === 'jier-set-lidle-sc') {
                const pct = Number(t.value) || 72;
                const ro = this.modal.querySelector('#jier-set-lidle-sc-val');
                if (ro) ro.textContent = `${pct}%`;
                this.storage.getDeviceLayout().launcherIdleScale = Number((pct / 100).toFixed(2));
                this.storage.save('launcher-idle-scale');
                this.onFullRefresh?.();
            }
        };

        this.modal.onchange = async (e) => {
            const t = e.target;
            if (t.matches('[data-action="toggle-show-all-dock"]')) {
                this.showAllInDock = Boolean(t.checked);
                this.render();
                return;
            }
            if (t.matches('[data-action="set-band"]')) {
                const ballId = t.getAttribute('data-ball-id');
                this.storage.updateItemLayout(ballId, { layerBand: t.value });
                this.onFullRefresh?.();
                this.render();
                return;
            }
            if (t.matches('[data-action="set-launcher-band"]')) {
                if (['low', 'mid', 'top'].includes(t.value)) {
                    this.storage.getDeviceLayout().launcherLayerBand = t.value;
                    this.storage.save('launcher-band');
                    this.onFullRefresh?.();
                    this.render();
                }
                return;
            }
            if (t.id === 'jier-ed-icon-type' && this.editingBallId) {
                const curIcon = this.storage.state.profiles[this.editingBallId]?.icon || {};
                const patch = {
                    icon: { ...curIcon, type: t.value },
                };
                // 切换为自定义图标类型时自动关闭「桌面保留原视觉」，避免换图后桌面仍显原球造成困惑
                if (t.value !== 'original') {
                    patch.advanced = { preserveOriginalVisual: false };
                }
                this.storage.updateProfile(this.editingBallId, patch);
                this.onFullRefresh?.();
                this.render();
                return;
            }
            if (t.id === 'jier-ed-strip-frame' && this.editingBallId) {
                const curIcon = this.storage.state.profiles[this.editingBallId]?.icon || {};
                const stripOn = Boolean(t.checked);
                const patch = {
                    icon: { ...curIcon, stripFrame: stripOn },
                };
                // 勾选「隐藏原球边框与底色」与「桌面保留原视觉」互斥，勾选无框贴纸时自动解除保留原视觉
                if (stripOn) {
                    patch.advanced = { preserveOriginalVisual: false };
                }
                this.storage.updateProfile(this.editingBallId, patch);
                this.onFullRefresh?.();
                this.render();
                return;
            }
            if (t.id === 'jier-ed-preserve-orig' && this.editingBallId) {
                const preserveOn = Boolean(t.checked);
                const curIcon = this.storage.state.profiles[this.editingBallId]?.icon || {};
                this.storage.updateProfile(this.editingBallId, {
                    ...(preserveOn ? { icon: { ...curIcon, stripFrame: false } } : {}),
                    advanced: { preserveOriginalVisual: preserveOn },
                });
                this.onFullRefresh?.();
                this.render();
                return;
            }
            if (t.id === 'jier-ed-icon-file' && this.editingBallId && t.files?.[0]) {
                try {
                    const dataUrl = await this.storage.icons.compressImageFile(t.files[0], 128);
                    const iconId = `ic_${this.editingBallId}_${Date.now()}`;
                    await this.storage.icons.save(iconId, dataUrl);
                    const curIcon = this.storage.state.profiles[this.editingBallId]?.icon || {};
                    // 上传新图标时自动取消「桌面保留原视觉」，确保桌面与轮盘同步立即换图
                    this.storage.updateProfile(this.editingBallId, {
                        icon: { ...curIcon, type: 'upload', value: iconId },
                        advanced: { preserveOriginalVisual: false },
                    });
                    this.onFullRefresh?.();
                    this.host.notify(`图标已压缩为 ${(dataUrl.length / 1024).toFixed(1)}KB 并存入本地图标库`, 'success');
                    this.render();
                } catch (err) {
                    this.host.notify(`图片处理失败: ${err.message}`, 'error');
                }
                return;
            }
            if (t.id === 'jier-ed-idle-fade' && this.editingBallId) {
                this.storage.updateItemLayout(this.editingBallId, { idleFade: t.checked });
                this.onFullRefresh?.();
                this.render();
                return;
            }
            if (t.id === 'jier-ed-idle-shrink' && this.editingBallId) {
                this.storage.updateItemLayout(this.editingBallId, { idleShrink: t.checked });
                this.onFullRefresh?.();
                this.render();
                return;
            }
            if (t.id === 'jier-ed-edge-tuck' && this.editingBallId) {
                this.styleEngine.applyBallDockConfig(this.editingBallId, { edgeTuck: Boolean(t.checked) });
                this.onFullRefresh?.();
                this.render();
                return;
            }
            if (t.id === 'jier-set-frameless') {
                this.storage.state.global.chickFrameless = t.checked;
                this.storage.save('chick-frameless');
                this.onFullRefresh?.();
                return;
            }
            if (t.id === 'jier-set-wheel-bg') {
                this.storage.state.global.wheelBackdrop = t.checked;
                this.storage.save('wheel-backdrop');
                this.onFullRefresh?.();
                return;
            }
            if (t.id === 'jier-set-chick-badge') {
                this.storage.state.global.showChickBadge = t.checked;
                this.storage.save('chick-badge');
                this.onFullRefresh?.();
                return;
            }
            if (t.id === 'jier-set-clean-titles') {
                this.storage.state.global.cleanTitles = t.checked;
                this.storage.save('clean-titles');
                this.onFullRefresh?.();
                this.render();
                return;
            }
            if (t.id === 'jier-set-enabled') {
                this.storage.state.global.enabled = t.checked;
                this.storage.save('toggle-enabled');
                this.onFullRefresh?.();
                this.render();
                return;
            }
            if (t.id === 'jier-set-licon-file' && t.files?.[0]) {
                try {
                    const dataUrl = await this.storage.icons.compressImageFile(t.files[0], 128);
                    const prevId = this.storage.state.global.launcherIcon?.type === 'upload'
                        ? this.storage.state.global.launcherIcon.value
                        : null;
                    const iconId = `ic_jier_launcher_${Date.now()}`;
                    await this.storage.icons.save(iconId, dataUrl);
                    this.storage.state.global.launcherIcon = { type: 'upload', value: iconId };
                    this.storage.save('launcher-icon');
                    if (prevId && prevId !== iconId) this.storage.icons.remove(prevId);
                    this.onFullRefresh?.();
                    this.host.notify(`吉尔母球图标已压缩为 ${(dataUrl.length / 1024).toFixed(1)}KB 并应用`, 'success');
                    this.render();
                } catch (err) {
                    this.host.notify(`图片处理失败: ${err.message}`, 'error');
                }
                return;
            }
            if (t.id === 'jier-set-lfade') {
                this.storage.getDeviceLayout().launcherEdgeIdleFade = t.checked;
                this.storage.save('launcher-fade');
                this.onFullRefresh?.();
                this.render();
                return;
            }
            if (t.id === 'jier-set-lshrink') {
                this.storage.getDeviceLayout().launcherIdleShrink = t.checked;
                this.storage.save('launcher-shrink');
                this.onFullRefresh?.();
                this.render();
                return;
            }
            if (t.id === 'jier-set-ltuck') {
                const launcher = this.getLauncher?.();
                if (launcher) {
                    launcher.applyDockConfig({ edgeTuck: Boolean(t.checked) });
                } else {
                    const dl = this.storage.getDeviceLayout();
                    if (t.checked && (dl.launcherDockMode || 'native') === 'native') dl.launcherDockMode = 'snap';
                    dl.launcherEdgeTuck = Boolean(t.checked);
                    this.storage.save('launcher-dock-config');
                }
                this.onFullRefresh?.();
                this.render();
                return;
            }
            if (t.id === 'jier-set-policy') {
                this.storage.state.global.discoveryPolicy = t.value;
                this.storage.save('policy');
                this.host.notify('已更新新悬浮球发现策略', 'info');
                return;
            }
            if (t.id === 'jier-set-gpu') {
                this.storage.state.global.reduceHiddenGpu = t.checked;
                this.storage.save('gpu-opt');
                this.onFullRefresh?.();
                return;
            }
            if (t.id === 'jier-set-bp') {
                this.storage.state.global.mobileBreakpoint = Math.max(480, Math.min(1280, Number(t.value) || 768));
                this.storage.currentDevice = this.storage.computeDeviceMode();
                this.storage.save('breakpoint');
                this.onFullRefresh?.();
                this.render();
                return;
            }
            if (t.id === 'jier-import-rules-file' && t.files?.[0]) {
                try {
                    const text = await t.files[0].text();
                    const added = this.storage.importRulePack(JSON.parse(text));
                    this.detector.scanNow({ immediateForNew: true });
                    this.onFullRefresh?.();
                    this.host.notify(`成功导入 ${added} 条社区适配规则`, 'success');
                    this.render();
                } catch (err) {
                    this.host.notify(`导入规则失败: ${err.message}`, 'error');
                }
                return;
            }
            if (t.id === 'jier-import-backup-file' && t.files?.[0]) {
                try {
                    const text = await t.files[0].text();
                    this.storage.importFullBackup(JSON.parse(text));
                    this.detector.scanNow({ immediateForNew: true });
                    this.onFullRefresh?.();
                    this.host.notify('已恢复个人完整备份配置', 'success');
                    this.render();
                } catch (err) {
                    this.host.notify(`恢复备份失败: ${err.message}`, 'error');
                }
            }
        };

        this._bindLayerDragDrop();
    }

    _bindLayerDragDrop() {
        const rows = this.modal.querySelectorAll('.jier-layer-row[draggable="true"]');
        rows.forEach((row) => {
            row.addEventListener('dragstart', (e) => {
                this._dragBallId = row.getAttribute('data-ball-id');
                row.classList.add('is-dragging-row');
                e.dataTransfer?.setData('text/plain', this._dragBallId || '');
            });
            row.addEventListener('dragend', () => {
                row.classList.remove('is-dragging-row');
                this.modal.querySelectorAll('.is-drop-over').forEach((n) => n.classList.remove('is-drop-over'));
                this._dragBallId = null;
            });
        });

        const dropZones = this.modal.querySelectorAll('[data-drop-band]');
        dropZones.forEach((zone) => {
            zone.addEventListener('dragover', (e) => {
                if (!this._dragBallId) return;
                e.preventDefault();
                zone.classList.add('is-drop-over');
            });
            zone.addEventListener('dragleave', () => {
                zone.classList.remove('is-drop-over');
            });
            zone.addEventListener('drop', (e) => {
                e.preventDefault();
                zone.classList.remove('is-drop-over');
                const draggedId = this._dragBallId || e.dataTransfer?.getData('text/plain');
                if (!draggedId) return;

                const targetBand = zone.getAttribute('data-drop-band');
                const targetRow = e.target.closest('.jier-layer-row');
                const targetId = targetRow?.getAttribute('data-ball-id');

                const entries = this._getOrderedBandMembers(targetBand)
                    .map((m) => m.id)
                    .filter((id) => id !== draggedId);

                if (targetId && entries.includes(targetId)) {
                    const rect = targetRow.getBoundingClientRect();
                    const insertAfter = e.clientY > rect.top + rect.height / 2;
                    const idx = entries.indexOf(targetId) + (insertAfter ? 1 : 0);
                    entries.splice(idx, 0, draggedId);
                } else {
                    entries.unshift(draggedId);
                }

                this.storage.reorderBand(targetBand, entries);
                this.onFullRefresh?.();
                this.render();
            });
        });
    }

    _moveLayerStep(ballId, dir) {
        const band =
            ballId === SELF_LAUNCHER_ID
                ? (this.storage.getDeviceLayout().launcherLayerBand || 'top')
                : (this.storage.getItemLayout(ballId).layerBand || 'low');
        const ordered = this._getOrderedBandMembers(band).map((m) => m.id);

        const idx = ordered.indexOf(ballId);
        if (idx === -1) return;
        const swapWith = dir === 'up' ? idx - 1 : idx + 1;
        if (swapWith < 0 || swapWith >= ordered.length) return;

        [ordered[idx], ordered[swapWith]] = [ordered[swapWith], ordered[idx]];
        this.storage.reorderBand(band, ordered);
        this.onFullRefresh?.();
        this.render();
    }

    _saveEditorForm(ballId) {
        if (!ballId || !this.storage.state.profiles[ballId]) return;
        const name = (this.modal.querySelector('#jier-ed-name')?.value || '').trim() || '未命名悬浮球';
        const band = this.modal.querySelector('#jier-ed-band')?.value || 'low';
        const scalePct = Number(this.modal.querySelector('#jier-ed-scale')?.value) || 100;
        const idleFade = Boolean(this.modal.querySelector('#jier-ed-idle-fade')?.checked);
        const idleOpPct = Number(this.modal.querySelector('#jier-ed-idle-op')?.value) || 35;
        const idleShrink = Boolean(this.modal.querySelector('#jier-ed-idle-shrink')?.checked);
        const idleScPct = Number(this.modal.querySelector('#jier-ed-idle-sc')?.value) || 65;

        const iconType = this.modal.querySelector('#jier-ed-icon-type')?.value || 'original';
        const iconValInput = this.modal.querySelector('#jier-ed-icon-val');
        const stripFrameInput = this.modal.querySelector('#jier-ed-strip-frame');
        const curIcon = this.storage.state.profiles[ballId].icon || {};
        const nextIcon = {
            ...curIcon,
            type: iconType,
            value: iconType === 'upload' ? curIcon.value : iconValInput ? iconValInput.value.trim() : curIcon.value,
            stripFrame: iconType !== 'original' ? Boolean(stripFrameInput ? stripFrameInput.checked : curIcon.stripFrame) : false,
        };

        const preserveOriginalVisual = nextIcon.stripFrame
            ? false
            : Boolean(this.modal.querySelector('#jier-ed-preserve-orig')?.checked);
        const triggerMode = this.modal.querySelector('#jier-ed-trigger')?.value || 'auto';
        const elevateLayer = Boolean(this.modal.querySelector('#jier-ed-elevate')?.checked);

        this.storage.updateProfile(ballId, {
            name,
            isNew: false,
            icon: nextIcon,
            advanced: {
                preserveOriginalVisual,
                triggerMode,
                elevateLayer,
            },
        });
        this.storage.updateItemLayout(ballId, {
            layerBand: band,
            scale: Number((scalePct / 100).toFixed(2)),
            idleFade,
            idleOpacity: Number((idleOpPct / 100).toFixed(2)),
            idleShrink,
            idleScale: Number((idleScPct / 100).toFixed(2)),
        });
        const edgeTuckInput = this.modal.querySelector('#jier-ed-edge-tuck');
        if (edgeTuckInput) {
            const curLayout = this.storage.getItemLayout(ballId);
            if (Boolean(edgeTuckInput.checked) !== Boolean(curLayout?.edgeTuck)) {
                this.styleEngine.applyBallDockConfig(ballId, { edgeTuck: Boolean(edgeTuckInput.checked) });
            }
        }

        this.onFullRefresh?.();
        this.host.notify(`已保存“${this._displayName(name)}”的全部管控配置`, 'success');
        this.editingBallId = null;
        this.render();
    }

    destroy() {
        this.close();
        clearTimeout(this._recenterTimer);
        if (this._escHandler) {
            document.removeEventListener('keydown', this._escHandler);
            this._escHandler = null;
        }
        if (this._viewportSyncHandler) {
            window.removeEventListener('resize', this._viewportSyncHandler);
            if (window.visualViewport) {
                window.visualViewport.removeEventListener('resize', this._viewportSyncHandler);
                window.visualViewport.removeEventListener('scroll', this._viewportSyncHandler);
            }
            this._viewportSyncHandler = null;
        }
        if (this.backdrop) {
            this.backdrop.remove();
            this.backdrop = null;
            this.modal = null;
        }
    }
}
