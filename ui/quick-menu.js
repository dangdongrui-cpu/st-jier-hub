/**
 * 吉尔总控中心 - 三形态轻量快捷层 (HubQuickMenu)
 * 点击小鸡母球时就近绽放，全程无全屏黑遮罩、不打断酒馆阅读，支持三种形态随时无缝切换：
 * 1. small-wheel（小轮盘·默认）：中心齿轮设置 + 单环紧贴融合「拾取 / 收纳」与悬浮窗，默认无底盘纯悬浮
 * 2. big-wheel（大轮盘）：中心齿轮设置 + 内环4工具（拾取/收纳/点选/理球）+ 外环8悬浮窗星轨
 * 3. table（表格式）：就近轻量宫格/列表卡片 + 底部工具条 + 控制台入口
 * 支持「轮盘底盘」开关、多球自动分页与滚轮翻圈、边缘防裁切自动弹移、右键透传原球菜单
 */

import { escapeHtml, formatDisplayTitle, svgIcon, renderBallIconHtml, hydrateAsyncIcons } from './icons.js?v=1.2.1';

function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
}

export const QUICK_MODE_LABELS = {
    'small-wheel': '小轮盘',
    'big-wheel': '大轮盘',
    table: '表格式',
};

export const QUICK_MODE_ORDER = ['small-wheel', 'big-wheel', 'table'];

export class HubQuickMenu {
    constructor({
        host,
        storage,
        detector,
        actionBridge,
        autoArranger,
        getAnchorRect,
        onOpenConsole,
        onRecenterConsole,
        onDockAll,
        onReleaseAll,
        onFullRefresh,
        onVisibilityChange,
    }) {
        this.host = host;
        this.storage = storage;
        this.detector = detector;
        this.actionBridge = actionBridge;
        this.autoArranger = autoArranger;
        this.getAnchorRect = getAnchorRect;
        this.onOpenConsole = onOpenConsole;
        this.onRecenterConsole = onRecenterConsole;
        this.onDockAll = onDockAll;
        this.onReleaseAll = onReleaseAll;
        this.onFullRefresh = onFullRefresh;
        this.onVisibilityChange = onVisibilityChange;

        this.isOpen = false;
        this.page = 0;
        this._hudFlashTimer = null;

        this.root = null;
        this.wheelEl = null;
        this.haloEl = null;
        this.orbitInnerEl = null;
        this.orbitOuterEl = null;
        this.coreEl = null;
        this.nodesEl = null;
        this.hudEl = null;
        this.pagerEl = null;
        this.tableEl = null;

        this._outsidePointerHandler = null;
        this._escHandler = null;
        this._wheelHandler = null;
        this._resizeHandler = null;
    }

    mount() {
        if (this.root && this.root.isConnected) return;

        const root = document.createElement('div');
        root.id = 'jier-hub-quick-root';
        root.className = 'jier-quick-root';
        root.setAttribute('data-jier-hub-own', 'true');
        root.innerHTML = `
            <div class="jier-wheel" id="jier-hub-wheel" data-jier-hub-own="true">
                <div class="jier-wheel-halo" id="jier-wheel-halo"></div>
                <div class="jier-wheel-orbit jier-wheel-orbit-inner" id="jier-wheel-orbit-inner"></div>
                <div class="jier-wheel-orbit jier-wheel-orbit-outer" id="jier-wheel-orbit-outer"></div>
                <div class="jier-wheel-hud" id="jier-wheel-hud"></div>
                <button type="button" class="jier-wheel-core" id="jier-wheel-core" title="打开完整控制台">
                    ${svgIcon('gear', 20)}
                </button>
                <div class="jier-wheel-nodes" id="jier-wheel-nodes"></div>
                <div class="jier-wheel-pager" id="jier-wheel-pager">
                    <button type="button" data-qpage="-1" title="上一圈">‹</button>
                    <span class="jier-wheel-page-text">1 / 1</span>
                    <button type="button" data-qpage="1" title="下一圈">›</button>
                </div>
            </div>
            <div class="jier-table-pop" id="jier-hub-table-pop" data-jier-hub-own="true"></div>
        `;

        document.body.appendChild(root);

        this.root = root;
        this.wheelEl = root.querySelector('#jier-hub-wheel');
        this.haloEl = root.querySelector('#jier-wheel-halo');
        this.orbitInnerEl = root.querySelector('#jier-wheel-orbit-inner');
        this.orbitOuterEl = root.querySelector('#jier-wheel-orbit-outer');
        this.coreEl = root.querySelector('#jier-wheel-core');
        this.nodesEl = root.querySelector('#jier-wheel-nodes');
        this.hudEl = root.querySelector('#jier-wheel-hud');
        this.pagerEl = root.querySelector('#jier-wheel-pager');
        this.tableEl = root.querySelector('#jier-hub-table-pop');

        // 中心齿轮：打开完整控制台
        this.coreEl.addEventListener('mouseenter', () => this._showHud('完整控制台与图层设置'));
        this.coreEl.addEventListener('mouseleave', () => this._hideHud());
        this.coreEl.addEventListener('click', (e) => {
            e.stopPropagation();
            if (e.isTrusted && Date.now() - (this._openedAt || 0) < 180) return;
            this.close();
            this.onOpenConsole?.();
        });

        // 翻圈分页按钮
        this.pagerEl.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-qpage]');
            if (!btn) return;
            e.stopPropagation();
            this._stepPage(Number(btn.getAttribute('data-qpage')) || 1);
        });

        this.syncTheme();
    }

    syncTheme() {
        if (!this.root) return;
        const theme = this.storage.state.global.theme || 'fairy';
        this.root.setAttribute('data-jier-theme', theme);
    }

    getMode() {
        const m = this.storage.state.global.quickMode;
        return QUICK_MODE_ORDER.includes(m) ? m : 'small-wheel';
    }

    cycleMode() {
        const cur = this.getMode();
        const next = QUICK_MODE_ORDER[(QUICK_MODE_ORDER.indexOf(cur) + 1) % QUICK_MODE_ORDER.length];
        this.storage.state.global.quickMode = next;
        this.storage.save('quick-mode');
        this.page = 0;
        if (this.isOpen) this.render();
        this.onFullRefresh?.();
        this.host.notify(`已切换快捷形态：${QUICK_MODE_LABELS[next]}`, 'info');
        return next;
    }

    _syncRootViewport() {
        if (!this.root) return;
        const vv = window.visualViewport;
        const vw = Math.max(240, Math.round(vv?.width || window.innerWidth || 375));
        const vh = Math.max(240, Math.round(vv?.height || window.innerHeight || 667));
        const offTop = Math.round(vv?.offsetTop || 0);
        const offLeft = Math.round(vv?.offsetLeft || 0);
        this.root.style.setProperty('top', `${offTop}px`, 'important');
        this.root.style.setProperty('left', `${offLeft}px`, 'important');
        this.root.style.setProperty('right', 'auto', 'important');
        this.root.style.setProperty('bottom', 'auto', 'important');
        this.root.style.setProperty('width', `${vw}px`, 'important');
        this.root.style.setProperty('height', `${vh}px`, 'important');
        try {
            const br = this.root.getBoundingClientRect();
            const dTop = br.top - offTop;
            const dLeft = br.left - offLeft;
            if (Math.abs(dTop) > 1 || Math.abs(dLeft) > 1) {
                this.root.style.setProperty('top', `${Math.round(offTop - dTop)}px`, 'important');
                this.root.style.setProperty('left', `${Math.round(offLeft - dLeft)}px`, 'important');
            }
        } catch {}
    }

    open() {
        this.mount();
        this.syncTheme();
        this._syncRootViewport();
        this.page = 0;
        this.isOpen = true;
        this._openedAt = Date.now();
        this.detector.scanNow();
        this._attachGlobalListeners();
        this.render();
        this.onVisibilityChange?.(true, this.getMode());
    }

    close() {
        if (!this.isOpen) return;
        this.isOpen = false;
        this._hideHud();
        this.wheelEl?.classList.remove('is-open');
        this.tableEl?.classList.remove('is-open');
        this._detachGlobalListeners();
        this.onVisibilityChange?.(false, this.getMode());
    }

    toggle() {
        if (this.isOpen) this.close();
        else this.open();
    }

    _attachGlobalListeners() {
        this._detachGlobalListeners();

        this._outsidePointerHandler = (e) => {
            if (!this.isOpen) return;
            const t = e.target;
            if (
                t?.closest?.('#jier-hub-quick-root') ||
                t?.closest?.('#jier-hub-mother-ball') ||
                t?.closest?.('#jier-hub-edge-tab')
            ) {
                return;
            }
            this.close();
        };

        this._escHandler = (e) => {
            if (e.key === 'Escape' && this.isOpen) {
                this.close();
            }
        };

        this._wheelHandler = (e) => {
            if (!this.isOpen) return;
            const mode = this.getMode();
            if (mode === 'table') return;
            if (!e.target?.closest?.('#jier-hub-wheel')) return;
            const totalPages = this._getTotalPages(mode);
            if (totalPages <= 1) return;
            e.preventDefault();
            this._stepPage(e.deltaY > 0 ? 1 : -1);
        };

        this._resizeHandler = () => {
            if (this.isOpen) this._positionActiveView();
        };

        // 延迟一帧绑定外部点击，避免触发开启的同一次点击立刻将其关闭
        requestAnimationFrame(() => {
            if (!this.isOpen) return;
            document.addEventListener('pointerdown', this._outsidePointerHandler, true);
        });
        document.addEventListener('keydown', this._escHandler);
        document.addEventListener('wheel', this._wheelHandler, { passive: false });
        window.addEventListener('resize', this._resizeHandler);
    }

    _detachGlobalListeners() {
        if (this._outsidePointerHandler) {
            document.removeEventListener('pointerdown', this._outsidePointerHandler, true);
            this._outsidePointerHandler = null;
        }
        if (this._escHandler) {
            document.removeEventListener('keydown', this._escHandler);
            this._escHandler = null;
        }
        if (this._wheelHandler) {
            document.removeEventListener('wheel', this._wheelHandler);
            this._wheelHandler = null;
        }
        if (this._resizeHandler) {
            window.removeEventListener('resize', this._resizeHandler);
            this._resizeHandler = null;
        }
    }

    _showHud(text) {
        if (!this.hudEl) return;
        clearTimeout(this._hudFlashTimer);
        this.hudEl.textContent = text;
        this.hudEl.classList.add('is-show');
    }

    _flashHud(text, durationMs = 2000) {
        if (!this.hudEl) return;
        clearTimeout(this._hudFlashTimer);
        this.hudEl.textContent = text;
        this.hudEl.classList.add('is-show');
        this._hudFlashTimer = setTimeout(() => {
            this.hudEl?.classList.remove('is-show');
        }, durationMs);
    }

    _hideHud() {
        clearTimeout(this._hudFlashTimer);
        this.hudEl?.classList.remove('is-show');
    }

    /**
     * 获取快捷层需要展示的在线悬浮窗列表（按层级带与顺序稳定排序）
     */
    _getEntries() {
        const devLayout = this.storage.getDeviceLayout();
        const scope = this.storage.state.global.quickScope || 'all';
        const bandRank = { top: 3, mid: 2, low: 1 };
        const list = [];

        for (const [ballId, el] of this.detector.onlineMap.entries()) {
            const profile = this.storage.state.profiles[ballId];
            if (!profile) continue;
            const layout = devLayout.items[ballId] || this.storage.ensureItemLayout(ballId);
            if (layout.placement === 'hidden') continue;
            if (scope === 'dock' && layout.placement !== 'dock') continue;
            list.push({ ballId, el, profile, layout });
        }

        list.sort((a, b) => {
            const diff = (bandRank[b.layout.layerBand] || 1) - (bandRank[a.layout.layerBand] || 1);
            if (diff !== 0) return diff;
            return (b.layout.order || 0) - (a.layout.order || 0);
        });
        return list;
    }

    _getAllOnlineEntries() {
        const devLayout = this.storage.getDeviceLayout();
        const list = [];
        for (const [ballId] of this.detector.onlineMap.entries()) {
            const profile = this.storage.state.profiles[ballId];
            if (!profile) continue;
            const layout = devLayout.items[ballId] || this.storage.ensureItemLayout(ballId);
            list.push({ ballId, profile, layout });
        }
        return list;
    }

    _getPageSize(mode) {
        return mode === 'small-wheel' ? 6 : 8;
    }

    _getTotalPages(mode) {
        const entries = this._getEntries();
        return Math.max(1, Math.ceil(entries.length / this._getPageSize(mode)));
    }

    _stepPage(delta) {
        const mode = this.getMode();
        const total = this._getTotalPages(mode);
        if (total <= 1) return;
        this.page = (this.page + delta + total) % total;
        this.render();
    }

    /**
     * 智能收纳 / 放回桌面切换动作：只要还有桌面球就一键收纳，若全在收纳里则一键放回桌面
     */
    _getSmartDockTool() {
        const allOnline = this._getAllOnlineEntries();
        const desktopCount = allOnline.filter((e) => e.layout.placement === 'desktop').length;
        if (desktopCount > 0 || allOnline.length === 0) {
            return {
                id: 'dockAll',
                icon: 'dock',
                shortLabel: '收纳',
                label: desktopCount > 0 ? `一键收纳全部（当前 ${desktopCount} 个在桌面）` : '一键收纳全部悬浮窗',
                run: () => {
                    this.onDockAll?.();
                    this.render();
                },
            };
        }
        return {
            id: 'releaseAll',
            icon: 'desktop',
            shortLabel: '放桌面',
            label: `全部放回桌面（当前 ${allOnline.length} 个已收纳）`,
            run: () => {
                this.onReleaseAll?.();
                this.render();
            },
        };
    }

    _getTools() {
        return {
            pickAll: {
                id: 'pickAll',
                icon: 'pickAll',
                shortLabel: '拾取',
                label: '一键拾取全页悬浮窗',
                run: () => {
                    const res = this.detector.deepScanAndPickAll();
                    this.onFullRefresh?.();
                    const hudMsg =
                        res.newlyFound > 0
                            ? `新拾取 ${res.newlyFound} 个 · 共 ${res.totalOnline} 个`
                            : `已扫描 · 当前共 ${res.totalOnline} 个`;
                    if (res.newlyFound > 0) {
                        this.host.notify(`深度扫描完成：新拾取 ${res.newlyFound} 个悬浮球（共 ${res.totalOnline} 个）`, 'success');
                    } else {
                        this.host.notify(`未发现新的遗漏悬浮球（当前已纳管 ${res.totalOnline} 个）`, 'info');
                    }
                    this.render();
                    this._flashHud(hudMsg, 2000);
                },
            },
            smartDock: this._getSmartDockTool(),
            recenterPanel: {
                id: 'recenterPanel',
                icon: 'recenter',
                shortLabel: '归位',
                label: '一键归位并打开总控台',
                run: () => {
                    this.close();
                    this.onRecenterConsole?.();
                },
            },
            pickOne: {
                id: 'pickOne',
                icon: 'target',
                shortLabel: '点选',
                label: '吸管点选单个悬浮窗',
                run: () => {
                    this.close();
                    this.detector.startElementPicker({
                        onPicked: (pickedId) => {
                            this.onFullRefresh?.();
                            this.host.notify(`已拾取并纳管“${this.storage.state.profiles[pickedId]?.name || '悬浮球'}”`, 'success');
                        },
                    });
                },
            },
            arrange: {
                id: 'arrange',
                icon: 'arrange',
                shortLabel: '理球',
                label: '一键沿边理球',
                run: () => {
                    const count = this.autoArranger.arrangeDesktopBalls();
                    this.onFullRefresh?.();
                    this.host.notify(count > 0 ? `已沿边整齐排布 ${count} 个桌面球` : '当前桌面没有保留的悬浮球', 'info');
                    this.render();
                },
            },
        };
    }

    _getAnchorCenter() {
        const rect = this.getAnchorRect?.();
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        if (rect && rect.width > 0 && rect.height > 0) {
            return {
                x: rect.left + rect.width / 2,
                y: rect.top + rect.height / 2,
                rect,
            };
        }
        return { x: vw - 42, y: Math.round(vh * 0.72), rect: null };
    }

    _positionActiveView(smallRadius = 52) {
        const mode = this.getMode();
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const anchor = this._getAnchorCenter();

        if (mode === 'table') {
            const popW = Math.min(278, vw - 24);
            const popH = Math.min(this.tableEl.offsetHeight || 268, vh - 32);
            const preferLeft = anchor.x > vw * 0.5;
            const gap = anchor.rect ? Math.max(anchor.rect.width / 2, 24) + 12 : 36;
            let px = preferLeft ? anchor.x - popW - gap : anchor.x + gap;
            px = clamp(px, 12, Math.max(12, vw - popW - 12));
            let py = clamp(anchor.y - popH / 2, 16, Math.max(16, vh - popH - 16));
            this.tableEl.style.width = `${popW}px`;
            this.tableEl.style.left = `${Math.round(px)}px`;
            this.tableEl.style.top = `${Math.round(py)}px`;
            this.tableEl.style.transformOrigin = preferLeft ? 'right center' : 'left center';
            return;
        }

        // 小轮盘 / 大轮盘：贴边点击时自动向屏内弹性微移，永不截断
        const isSmall = mode === 'small-wheel';
        const showBackdrop = Boolean(this.storage.state.global.wheelBackdrop);
        const safeX = isSmall ? (showBackdrop ? smallRadius + 34 : smallRadius + 28) : 142;
        const safeTop = isSmall ? smallRadius + 50 : 162;
        const safeBottom = isSmall ? smallRadius + 40 : 154;

        const wx = clamp(anchor.x, safeX, Math.max(safeX, vw - safeX));
        const wy = clamp(anchor.y, safeTop, Math.max(safeTop, vh - safeBottom));
        this.wheelEl.style.left = `${Math.round(wx)}px`;
        this.wheelEl.style.top = `${Math.round(wy)}px`;
    }

    render() {
        if (!this.isOpen || !this.root) return;
        this.syncTheme();

        const mode = this.getMode();
        this.onVisibilityChange?.(true, mode);
        const entries = this._getEntries();
        const tools = this._getTools();
        const cleanTitles = this.storage.state.global.cleanTitles !== false;
        const showBackdrop = Boolean(this.storage.state.global.wheelBackdrop);

        if (mode === 'table') {
            this.wheelEl.classList.remove('is-open');
            this._renderTablePopover(entries, tools, cleanTitles);
            this.tableEl.classList.add('is-open');
            this._positionActiveView();
            return;
        }

        this.tableEl.classList.remove('is-open');
        this.nodesEl.innerHTML = '';
        this._hideHud();

        const pageSize = this._getPageSize(mode);
        const totalPages = Math.max(1, Math.ceil(entries.length / pageSize));
        if (this.page >= totalPages) this.page = 0;
        const slice = entries.slice(this.page * pageSize, (this.page + 1) * pageSize);

        let smallRadius = 52;
        if (mode === 'small-wheel') {
            // 小轮盘：单环融合 [拾取, 收纳, 归位] + 悬浮窗，超紧贴花瓣环绕
            const ringItems = [
                { kind: 'tool', tool: tools.pickAll },
                { kind: 'tool', tool: tools.smartDock },
                { kind: 'tool', tool: tools.recenterPanel },
                ...slice.map((entry) => ({ kind: 'ball', entry })),
            ];
            const n = ringItems.length;
            smallRadius = n <= 5 ? 46 : n === 6 ? 49 : n === 7 ? 53 : n === 8 ? 57 : 61;

            this.wheelEl.dataset.wheelKind = 'small';
            this.coreEl.style.width = '40px';
            this.coreEl.style.height = '40px';
            this.coreEl.style.left = '-20px';
            this.coreEl.style.top = '-20px';

            this.haloEl.classList.toggle('is-no-bg', !showBackdrop);
            const haloD = (smallRadius + 24) * 2;
            this.haloEl.style.width = `${haloD}px`;
            this.haloEl.style.height = `${haloD}px`;
            this.haloEl.style.left = `${-haloD / 2}px`;
            this.haloEl.style.top = `${-haloD / 2}px`;

            this.orbitInnerEl.classList.remove('is-visible');
            this.orbitOuterEl.classList.toggle('is-visible', showBackdrop);
            this.orbitOuterEl.style.width = `${smallRadius * 2}px`;
            this.orbitOuterEl.style.height = `${smallRadius * 2}px`;
            this.orbitOuterEl.style.left = `${-smallRadius}px`;
            this.orbitOuterEl.style.top = `${-smallRadius}px`;

            this.hudEl.style.top = `${-(smallRadius + 46)}px`;
            this.pagerEl.style.top = `${smallRadius + 24}px`;

            const step = (Math.PI * 2) / n;
            // 让 3 个工具对称拱卫在正上方（10:30 / 12:00 / 1:30）
            const startAngle = -Math.PI / 2 - step;

            ringItems.forEach((item, i) => {
                const ang = startAngle + i * step;
                const tx = Math.cos(ang) * smallRadius;
                const ty = Math.sin(ang) * smallRadius;
                if (item.kind === 'tool') {
                    this._appendWheelNode({
                        tx,
                        ty,
                        size: 33,
                        delay: i * 16,
                        isTool: true,
                        toolId: item.tool.id,
                        html: svgIcon(item.tool.icon, 15),
                        hudText: item.tool.label,
                        onClick: () => item.tool.run(),
                    });
                } else {
                    this._appendBallWheelNode(item.entry, tx, ty, 35, 16 + i * 18, cleanTitles);
                }
            });
        } else {
            // 大轮盘：同心双环（内环 4 工具 + 外环最多 8 悬浮窗）
            this.wheelEl.dataset.wheelKind = 'big';
            this.coreEl.style.width = '48px';
            this.coreEl.style.height = '48px';
            this.coreEl.style.left = '-24px';
            this.coreEl.style.top = '-24px';

            this.haloEl.classList.toggle('is-no-bg', !showBackdrop);
            const haloD = 264;
            this.haloEl.style.width = `${haloD}px`;
            this.haloEl.style.height = `${haloD}px`;
            this.haloEl.style.left = `${-haloD / 2}px`;
            this.haloEl.style.top = `${-haloD / 2}px`;

            this.orbitInnerEl.classList.toggle('is-visible', showBackdrop);
            this.orbitInnerEl.style.width = '110px';
            this.orbitInnerEl.style.height = '110px';
            this.orbitInnerEl.style.left = '-55px';
            this.orbitInnerEl.style.top = '-55px';

            this.orbitOuterEl.classList.toggle('is-visible', showBackdrop);
            this.orbitOuterEl.style.width = '206px';
            this.orbitOuterEl.style.height = '206px';
            this.orbitOuterEl.style.left = '-103px';
            this.orbitOuterEl.style.top = '-103px';

            this.hudEl.style.top = '-154px';
            this.pagerEl.style.top = '134px';

            const isMobile = this.storage.currentDevice === 'mobile';
            const innerTools = isMobile
                ? [tools.pickAll, tools.smartDock, tools.arrange, tools.recenterPanel]
                : [tools.pickAll, tools.smartDock, tools.pickOne, tools.arrange, tools.recenterPanel];
            innerTools.forEach((tool, i) => {
                const ang = -Math.PI / 2 + (i * Math.PI * 2) / innerTools.length;
                this._appendWheelNode({
                    tx: Math.cos(ang) * 55,
                    ty: Math.sin(ang) * 55,
                    size: 34,
                    delay: i * 18,
                    isTool: true,
                    toolId: tool.id,
                    html: svgIcon(tool.icon, 15),
                    hudText: tool.label,
                    onClick: () => tool.run(),
                });
            });

            slice.forEach((entry, i) => {
                const ang = -Math.PI / 2 + (i * Math.PI * 2) / Math.max(1, slice.length);
                this._appendBallWheelNode(entry, Math.cos(ang) * 103, Math.sin(ang) * 103, 42, 36 + i * 20, cleanTitles);
            });
        }

        // 分页器控制
        const hasPages = totalPages > 1;
        this.pagerEl.classList.toggle('is-visible', hasPages);
        const pageText = this.pagerEl.querySelector('.jier-wheel-page-text');
        if (pageText) pageText.textContent = `${this.page + 1} / ${totalPages}`;

        hydrateAsyncIcons(this.nodesEl, this.storage);
        this._positionActiveView(smallRadius);

        // 强制一次布局刷新，保证首次展开时每个节点必触发中心向外弹性绽放动效
        void this.wheelEl.offsetWidth;
        requestAnimationFrame(() => {
            if (this.isOpen && this.getMode() !== 'table') {
                this.wheelEl.classList.add('is-open');
            }
        });
    }

    _appendBallWheelNode(entry, tx, ty, size, delay, cleanTitles) {
        const { ballId, profile, layout } = entry;
        const shortName = formatDisplayTitle(profile.name, cleanTitles);
        const stateLabel = layout.placement === 'desktop' ? '桌面' : '已收纳';
        const bgStyle = profile.originalPreview?.bg ? `--jier-prev-bg:${escapeHtml(profile.originalPreview.bg)};` : '';
        const innerHtml = `<span class="jier-wheel-ball-inner" style="${bgStyle}">${renderBallIconHtml(profile, this.detector, this.storage)}</span>`;

        const btn = this._appendWheelNode({
            tx,
            ty,
            size,
            delay,
            isTool: false,
            html: innerHtml,
            hudText: `${shortName} · ${stateLabel}`,
            ballId,
            onClick: () => {
                if (this.storage.state.profiles[ballId]) {
                    this.storage.state.profiles[ballId].isNew = false;
                }
                this.close();
                this.actionBridge.triggerBall(ballId);
            },
        });

        btn.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.actionBridge.triggerContextMenu(ballId);
            this.host.notify(`已向“${shortName}”透传右键事件`, 'info');
        });
    }

    _appendWheelNode({ tx, ty, size, delay, isTool, html, hudText, ballId = null, toolId = null, onClick }) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `jier-wheel-node ${isTool ? 'is-tool' : 'is-ball'}`;
        if (ballId) btn.setAttribute('data-ball-id', ballId);
        if (toolId) btn.setAttribute('data-qtool', toolId);
        btn.style.width = `${size}px`;
        btn.style.height = `${size}px`;
        btn.style.marginLeft = `${-size / 2}px`;
        btn.style.marginTop = `${-size / 2}px`;
        btn.style.setProperty('--jier-tx', `${Math.round(tx)}px`);
        btn.style.setProperty('--jier-ty', `${Math.round(ty)}px`);
        btn.style.transitionDelay = `${delay}ms`;
        btn.innerHTML = html;
        btn.addEventListener('mouseenter', () => this._showHud(hudText));
        btn.addEventListener('mouseleave', () => this._hideHud());
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (e.isTrusted && Date.now() - (this._openedAt || 0) < 180) return;
            onClick();
        });
        this.nodesEl.appendChild(btn);
        return btn;
    }

    _renderTablePopover(entries, tools, cleanTitles) {
        const view = this.storage.state.global.tableView === 'list' ? 'list' : 'grid';

        const bodyHtml =
            entries.length === 0
                ? `<div class="jier-table-empty">
                        <div>暂无在线受控悬浮窗</div>
                        <div class="jier-muted">点下方「拾取」即可一键收录</div>
                   </div>`
                : `<div class="jier-table-items ${view === 'list' ? 'is-list' : 'is-grid'}">
                        ${entries
                            .map(({ ballId, profile, layout }) => {
                                const display = formatDisplayTitle(profile.name, cleanTitles);
                                const bgStyle = profile.originalPreview?.bg ? `--jier-prev-bg:${escapeHtml(profile.originalPreview.bg)};` : '';
                                const dotCls = layout.placement === 'desktop' ? 'is-desk' : 'is-dock';
                                return `
                                <button type="button" class="jier-table-item" data-qball="${escapeHtml(ballId)}" title="${escapeHtml(profile.name)}（左键打开 / 右键透传）">
                                    <span class="jier-table-icon" style="${bgStyle}">
                                        ${renderBallIconHtml(profile, this.detector, this.storage)}
                                        <span class="jier-table-dot ${dotCls}"></span>
                                    </span>
                                    <span class="jier-table-name">${escapeHtml(display)}</span>
                                </button>`;
                            })
                            .join('')}
                   </div>`;

        const isMobile = this.storage.currentDevice === 'mobile';
        this.tableEl.innerHTML = `
            <div class="jier-table-head">
                <div class="jier-table-title">
                    <span>吉尔快捷坞</span>
                    <span class="jier-table-count">${entries.length}</span>
                </div>
                <div class="jier-table-head-acts">
                    <button type="button" class="jier-table-mini" data-qact="toggle-view" title="${view === 'grid' ? '切换列表视图' : '切换宫格视图'}">
                        ${svgIcon(view === 'grid' ? 'list' : 'grid', 13)}
                    </button>
                    <button type="button" class="jier-table-mini" data-qact="cycle-mode" title="切换快捷形态（小轮盘 / 大轮盘 / 表格式）">
                        ${svgIcon('smallWheel', 13)}
                    </button>
                    <button type="button" class="jier-table-console" data-qact="open-console" title="打开完整控制台">
                        ${svgIcon('gear', 13)}<span>控制台</span>
                    </button>
                </div>
            </div>
            ${bodyHtml}
            <div class="jier-table-foot">
                <button type="button" class="jier-table-tool" data-qtool="pickAll" title="${escapeHtml(tools.pickAll.label)}">${svgIcon('pickAll', 13)}<span>拾取</span></button>
                <button type="button" class="jier-table-tool" data-qtool="smartDock" title="${escapeHtml(tools.smartDock.label)}">${svgIcon(tools.smartDock.icon, 13)}<span>${escapeHtml(tools.smartDock.shortLabel)}</span></button>
                ${
                    isMobile
                        ? ''
                        : `<button type="button" class="jier-table-tool" data-qtool="pickOne" title="${escapeHtml(tools.pickOne.label)}">${svgIcon('target', 13)}<span>点选</span></button>`
                }
                <button type="button" class="jier-table-tool" data-qtool="arrange" title="${escapeHtml(tools.arrange.label)}">${svgIcon('arrange', 13)}<span>理球</span></button>
                <button type="button" class="jier-table-tool" data-qtool="recenterPanel" title="${escapeHtml(tools.recenterPanel.label)}">${svgIcon('recenter', 13)}<span>归位</span></button>
            </div>
        `;

        hydrateAsyncIcons(this.tableEl, this.storage);

        this.tableEl.onclick = (e) => {
            e.stopPropagation();
            if (e.isTrusted && Date.now() - (this._openedAt || 0) < 180) return;
            const actBtn = e.target.closest('[data-qact]');
            if (actBtn) {
                const act = actBtn.getAttribute('data-qact');
                if (act === 'open-console') {
                    this.close();
                    this.onOpenConsole?.();
                } else if (act === 'toggle-view') {
                    this.storage.state.global.tableView = view === 'grid' ? 'list' : 'grid';
                    this.storage.save('table-view');
                    this.render();
                } else if (act === 'cycle-mode') {
                    this.cycleMode();
                }
                return;
            }
            const toolBtn = e.target.closest('[data-qtool]');
            if (toolBtn) {
                const key = toolBtn.getAttribute('data-qtool');
                tools[key]?.run?.();
                return;
            }
            const ballBtn = e.target.closest('[data-qball]');
            if (ballBtn) {
                const ballId = ballBtn.getAttribute('data-qball');
                if (ballId) {
                    if (this.storage.state.profiles[ballId]) {
                        this.storage.state.profiles[ballId].isNew = false;
                    }
                    this.close();
                    this.actionBridge.triggerBall(ballId);
                }
            }
        };

        this.tableEl.oncontextmenu = (e) => {
            const ballBtn = e.target.closest('[data-qball]');
            if (!ballBtn) return;
            const ballId = ballBtn.getAttribute('data-qball');
            if (ballId) {
                e.preventDefault();
                e.stopPropagation();
                this.actionBridge.triggerContextMenu(ballId);
                this.host.notify('已向原悬浮球透传右键事件', 'info');
            }
        };
    }

    destroy() {
        this.close();
        if (this.root) {
            this.root.remove();
            this.root = null;
        }
    }
}
