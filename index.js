/**
 * 吉尔总控中心 (ST-JierHub) v1.2.1 主入口
 * 零闪屏早启动 -> 宿主就绪 -> 三层存储载入 -> 核心探测/样式/代理/排布引擎协同 -> 纯鸟入口、三形态快捷层与完整控制台挂载
 */

import { HostAdapter } from './core/host-adapter.js?v=1.2.1';
import { StorageManager } from './core/storage.js?v=1.2.1';
import { BallDetector } from './core/detector.js?v=1.2.1';
import { StyleEngine } from './core/style-engine.js?v=1.2.1';
import { ActionBridge } from './core/action-bridge.js?v=1.2.1';
import { AutoArranger } from './core/auto-arrange.js?v=1.2.1';
import { HubLauncher } from './ui/launcher.js?v=1.2.1';
import { HubQuickMenu, QUICK_MODE_ORDER } from './ui/quick-menu.js?v=1.2.1';
import { HubPanel } from './ui/panel.js?v=1.2.1';

// =========================================================================
// 第 0 毫秒零闪屏预注入：在等待异步上下文与其他插件加载前，立即埋伏静态 CSS 规则
// =========================================================================
const host = new HostAdapter();
try {
    const cachedCss = host.readFastCssCache();
    if (cachedCss) {
        const preStyle = document.createElement('style');
        preStyle.id = 'jier-hub-preflight-style';
        preStyle.setAttribute('data-jier-hub-own', 'true');
        preStyle.textContent = cachedCss;
        (document.head || document.documentElement).appendChild(preStyle);
    }
} catch {
    // 静态样式预注入绝不阻断宿主启动
}

async function bootstrapJierHub() {
    if (window.__ST_JIER_HUB_BOOTED__) return;
    window.__ST_JIER_HUB_BOOTED__ = true;
    if (!window.__ST_JIER_HUB_SOURCE__) {
        window.__ST_JIER_HUB_SOURCE__ = 'extension';
    }

    await host.waitForHostReady();

    const builtinRules = await host.loadBuiltinRules();
    const storage = new StorageManager(host);
    await storage.load();

    const detector = new BallDetector({ host, storage, builtinRules });
    const styleEngine = new StyleEngine({ host, storage, detector });
    const actionBridge = new ActionBridge({ host, storage, detector });
    const autoArranger = new AutoArranger({ storage, detector, styleEngine });

    let launcher = null;
    let quickMenu = null;
    let panel = null;

    let extDrawerBodyEl = null;

    /**
     * 同步酒馆顶部「扩展设置」折叠栏内桌面入口形态与快捷形态的高亮状态
     */
    const syncExtDrawerUi = () => {
        if (!extDrawerBodyEl || !extDrawerBodyEl.isConnected) return;
        const devLayout = storage.getDeviceLayout();
        const curLauncherMode = devLayout.launcherMode || 'ball';
        const curQuickMode = storage.state.global.quickMode || 'small-wheel';
        extDrawerBodyEl.querySelectorAll('[data-ext-launcher-mode]').forEach((btn) => {
            btn.classList.toggle('is-active', btn.getAttribute('data-ext-launcher-mode') === curLauncherMode);
        });
        extDrawerBodyEl.querySelectorAll('[data-ext-quick-mode]').forEach((btn) => {
            btn.classList.toggle('is-active', btn.getAttribute('data-ext-quick-mode') === curQuickMode);
        });
    };

    /**
     * 全链路刷新：同步提权 -> 编译应用样式 -> 同步母球外观/皮肤 -> 若快捷层或面板打开则同步视图
     */
    const refreshAll = () => {
        actionBridge.syncAllElevations();
        styleEngine.applyAll();
        launcher?.render();
        quickMenu?.syncTheme();
        if (quickMenu?.isOpen) quickMenu.render();
        panel?.syncTheme();
        syncExtDrawerUi();
    };

    /**
     * 一键紧急自救还原：归还提权、放回所有球到桌面、恢复默认缩放与坐标
     */
    const emergencyReset = () => {
        quickMenu?.close();
        actionBridge.returnAllReparented();
        actionBridge.restoreAllElevations();
        const devLayout = storage.getDeviceLayout();
        devLayout.launcherMode = 'ball';
        devLayout.launcherLayerBand = 'top';
        devLayout.launcherOrder = 450;
        devLayout.launcherOpacity = 0.96;
        devLayout.launcherIdleShrink = false;
        devLayout.launcherDockMode = 'native';
        devLayout.launcherEdgeTuck = false;
        devLayout.panelPos = null;
        devLayout.launcherPos = { side: 'right', topPercent: 72, xPercent: null, x: null, y: null };
        for (const item of Object.values(devLayout.items)) {
            if (!item) continue;
            item.placement = 'desktop';
            item.scale = 1.0;
            item.idleFade = false;
            item.idleShrink = false;
            item.dockMode = 'native';
            item.edgeTuck = false;
            item.customPos = null;
            item.layerBand = 'low';
        }
        storage.state.global.enabled = true;
        storage.save('emergency-reset');
        refreshAll();
        host.notify('已紧急还原全部悬浮球至桌面默认状态', 'success');
    };

    panel = new HubPanel({
        host,
        storage,
        detector,
        styleEngine,
        actionBridge,
        autoArranger,
        getLauncher: () => launcher,
        onEmergencyReset: emergencyReset,
        onFullRefresh: refreshAll,
        onBeforeOpen: () => quickMenu?.close(),
    });

    quickMenu = new HubQuickMenu({
        host,
        storage,
        detector,
        actionBridge,
        autoArranger,
        getAnchorRect: () => launcher?.getAnchorRect() || null,
        onOpenConsole: (tab) => panel.open(tab),
        onRecenterConsole: () => panel.recenter({ openIfClosed: true }),
        onDockAll: () => panel.dockAllOnline(),
        onReleaseAll: () => panel.releaseAllToDesktop(),
        onFullRefresh: refreshAll,
        onVisibilityChange: (open, mode) => {
            // 小轮盘 / 大轮盘展开时平滑隐去母球化身为轮盘，表格式展开时保持母球作为旁侧锚点
            launcher?.setWheelMorphed(open && mode !== 'table');
        },
    });

    launcher = new HubLauncher({
        host,
        storage,
        detector,
        onToggleQuickMenu: () => quickMenu.toggle(),
        onCycleQuickMode: () => quickMenu.cycleMode(),
    });

    // 挂载总入口、三形态快捷层、完整控制台与逃生通道
    launcher.mount();
    quickMenu.mount();
    panel.mount();

    host.mountWandMenuEntry({
        iconUrl: host.resolveAssetUrl('assets/jier-icon.png'),
        onTogglePanel: () => panel.toggle(),
    });

    host.mountExtensionsDrawerEntry((bodyEl) => {
        extDrawerBodyEl = bodyEl;
        bodyEl.innerHTML = `
            <div class="jier-ext-fallback">
                <div class="jier-muted">如果桌面小鸡已切换为“仅魔棒模式”或意外丢失，可随时在此打开/归位总控台、切换形态或紧急还原。</div>
                <div class="jier-btn-wrap">
                    <button type="button" class="menu_button" id="jier-ext-open-btn">打开吉尔总控中心</button>
                    <button type="button" class="menu_button" id="jier-ext-recenter-btn">一键归位总控台</button>
                    <button type="button" class="menu_button" id="jier-ext-pickall-btn">一键拾取全部悬浮球</button>
                    <button type="button" class="menu_button" id="jier-ext-dock-btn">一键收纳全部悬浮球</button>
                    <button type="button" class="menu_button" id="jier-ext-reset-btn">紧急还原全部悬浮球</button>
                </div>
                <div class="jier-ext-group">
                    <div class="jier-ext-label">切换桌面总入口形态</div>
                    <div class="jier-ext-seg">
                        <button type="button" class="menu_button" data-ext-launcher-mode="ball">浮动母球</button>
                        <button type="button" class="menu_button" data-ext-launcher-mode="edge">贴边条</button>
                        <button type="button" class="menu_button" data-ext-launcher-mode="wand">仅魔棒</button>
                    </div>
                </div>
                <div class="jier-ext-group">
                    <div class="jier-ext-label">切换快捷形态</div>
                    <div class="jier-ext-seg">
                        <button type="button" class="menu_button" data-ext-quick-mode="small-wheel">小轮盘</button>
                        <button type="button" class="menu_button" data-ext-quick-mode="big-wheel">大轮盘</button>
                        <button type="button" class="menu_button" data-ext-quick-mode="table">表格式</button>
                    </div>
                </div>
            </div>
        `;
        bodyEl.querySelector('#jier-ext-open-btn')?.addEventListener('click', () => panel.open());
        bodyEl.querySelector('#jier-ext-recenter-btn')?.addEventListener('click', () => {
            panel.recenter({ openIfClosed: true });
        });
        bodyEl.querySelector('#jier-ext-pickall-btn')?.addEventListener('click', () => {
            const res = detector.deepScanAndPickAll();
            refreshAll();
            host.notify(`深度扫描完成：新拾取 ${res.newlyFound} 个悬浮球（当前在线共 ${res.totalOnline} 个）`, 'success');
        });
        bodyEl.querySelector('#jier-ext-dock-btn')?.addEventListener('click', () => panel.dockAllOnline());
        bodyEl.querySelector('#jier-ext-reset-btn')?.addEventListener('click', () => emergencyReset());
        bodyEl.querySelectorAll('[data-ext-launcher-mode]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const mode = btn.getAttribute('data-ext-launcher-mode');
                if (!['ball', 'edge', 'wand'].includes(mode)) return;
                storage.getDeviceLayout().launcherMode = mode;
                storage.save('ext-launcher-mode');
                refreshAll();
                if (panel.isOpen) panel.render();
                const labelMap = { ball: '浮动母球', edge: '贴边条', wand: '仅魔棒' };
                host.notify(`桌面总入口已切换为「${labelMap[mode]}」`, 'info');
            });
        });
        bodyEl.querySelectorAll('[data-ext-quick-mode]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const mode = btn.getAttribute('data-ext-quick-mode');
                if (!QUICK_MODE_ORDER.includes(mode)) return;
                storage.state.global.quickMode = mode;
                storage.save('ext-quick-mode');
                refreshAll();
                if (panel.isOpen) panel.render();
                const labelMap = { 'small-wheel': '小轮盘', 'big-wheel': '大轮盘', table: '表格式' };
                host.notify(`快捷形态已切换为「${labelMap[mode]}」`, 'info');
            });
        });
        syncExtDrawerUi();
    });

    // 注册斜杠命令 /jierhub
    host.registerSlashCommand((sub) => {
        if (sub === 'recenter') {
            panel.recenter({ openIfClosed: true });
            return '吉尔总控中心：已一键归位并打开总控台。';
        }
        if (sub === 'reset') {
            emergencyReset();
            return '吉尔总控中心：已紧急还原全部悬浮球。';
        }
        if (sub === 'pickall') {
            const res = detector.deepScanAndPickAll();
            refreshAll();
            if (panel.isOpen) panel.render();
            return `吉尔总控中心：深度扫描完成，新拾取 ${res.newlyFound} 个悬浮球（当前在线共 ${res.totalOnline} 个）。`;
        }
        if (sub === 'dock') {
            panel.dockAllOnline();
            return '吉尔总控中心：已一键收纳当前所有在线悬浮球。';
        }
        if (sub === 'release') {
            panel.releaseAllToDesktop();
            return '吉尔总控中心：已将全部悬浮球放回桌面。';
        }
        if (sub === 'toggle') {
            storage.state.global.enabled = !storage.state.global.enabled;
            storage.save('slash-toggle');
            refreshAll();
            return `吉尔总控中心：已${storage.state.global.enabled ? '启用' : '暂停'}。`;
        }
        panel.open();
        return '吉尔总控中心：已打开总控面板。';
    });

    // 绑定探测、响应式设备断点切换、以及酒馆切角色/切聊天事件
    detector.onChange(() => {
        refreshAll();
        if (panel.isOpen) panel.render();
    });

    storage.bindResponsiveWatcher();
    storage.onChange((reason) => {
        if (reason === 'device-change') {
            refreshAll();
            autoArranger.clampDesktopBallsToViewport();
            if (panel.isOpen) panel.render();
        } else if (reason === 'viewport-resize') {
            launcher.render();
            autoArranger.clampDesktopBallsToViewport();
        }
    });

    let chatScanTimers = [];
    const scheduleStaggeredChatScans = () => {
        for (const id of chatScanTimers) clearTimeout(id);
        chatScanTimers = [300, 1000, 2200, 4000].map((delay) =>
            setTimeout(() => {
                detector.scanNow();
                refreshAll();
                if (panel.isOpen) panel.render();
            }, delay),
        );
    };

    host.subscribeHostEvents({
        onChatChanged: scheduleStaggeredChatScans,
        onAppReady: scheduleStaggeredChatScans,
    });

    // 启动轻量顶层监听并执行初次同步
    detector.startObserving();
    refreshAll();
    const initScanTimer = setTimeout(() => {
        if (!window.__ST_JIER_HUB_BOOTED__) return;
        detector.scanNow();
        refreshAll();
    }, 1200);

    /**
     * 完整无痕卸载（供酒馆助手关闭/重载全局脚本或外部调试调用）
     */
    const destroyJierHub = () => {
        clearTimeout(initScanTimer);
        for (const id of chatScanTimers) clearTimeout(id);
        chatScanTimers = [];
        try { storage.unbindResponsiveWatcher(); } catch {}
        try { detector.stopObserving(); } catch {}
        try { actionBridge.returnAllReparented(); } catch {}
        try { actionBridge.restoreAllElevations(); } catch {}
        try { styleEngine.destroy(); } catch {}
        try { quickMenu?.destroy(); } catch {}
        try { launcher?.destroy(); } catch {}
        try { panel?.destroy(); } catch {}
        try { host.destroy(); } catch {}
        document.getElementById('jier-hub-bundle-style')?.remove();
        try {
            for (const el of detector.onlineMap.values()) {
                el?.removeAttribute?.('data-jier-ball-id');
            }
        } catch {}
        document.querySelectorAll('[data-jier-ball-id]').forEach((el) => {
            el.removeAttribute('data-jier-ball-id');
        });
        window.__ST_JIER_HUB_BOOTED__ = false;
        delete window.__ST_JIER_HUB_DESTROY__;
        delete window.STJierHub;
    };
    window.__ST_JIER_HUB_DESTROY__ = destroyJierHub;

    // 暴露全局调试与未来开放注册协议预留口
    window.STJierHub = {
        version: '1.2.1',
        source: window.__ST_JIER_HUB_SOURCE__,
        host,
        storage,
        detector,
        styleEngine,
        actionBridge,
        autoArranger,
        launcher,
        quickMenu,
        panel,
        open: (tab) => panel.open(tab),
        recenterPanel: (opts) => panel.recenter({ openIfClosed: true, ...(opts || {}) }),
        close: () => {
            quickMenu.close();
            panel.close();
        },
        openQuick: () => quickMenu.open(),
        closeQuick: () => quickMenu.close(),
        toggleQuick: () => quickMenu.toggle(),
        setQuickMode: (mode) => {
            if (!QUICK_MODE_ORDER.includes(mode)) return;
            storage.state.global.quickMode = mode;
            storage.save('api-quick-mode');
            refreshAll();
            if (panel.isOpen) panel.render();
        },
        setTheme: (theme) => {
            if (!['fairy', 'glass', 'host', 'paper'].includes(theme)) return;
            storage.state.global.theme = theme;
            storage.save('api-theme');
            refreshAll();
            if (panel.isOpen) panel.render();
        },
        pickAll: () => {
            const res = detector.deepScanAndPickAll();
            refreshAll();
            if (panel.isOpen) panel.render();
            return res;
        },
        dockAll: () => panel.dockAllOnline(),
        releaseAll: () => panel.releaseAllToDesktop(),
        emergencyReset,
        destroy: destroyJierHub,
        scanNow: (opts) => {
            detector.scanNow(opts);
            refreshAll();
        },
        /** 预留：未来可供新插件主动接入的注册钩子 */
        registerExternalBall(el, meta = {}) {
            if (!el) return null;
            const id = detector.registerBallElement(el, { isManual: true });
            if (id && meta.name) {
                storage.updateProfile(id, {
                    name: meta.name,
                    advanced: {
                        drawerKeywords: meta.drawerKeywords || [meta.name],
                        triggerMode: meta.triggerMode || 'auto',
                    },
                });
            }
            refreshAll();
            return id;
        },
    };

    console.info(`[吉尔总控中心] v1.2.1 启动完成 | 宿主: ${host.getHostName()} | 端型: ${storage.currentDevice}`);
}

bootstrapJierHub().catch((err) => {
    console.error('[吉尔总控中心] 启动发生未预期异常:', err);
});
