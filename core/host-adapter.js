/**
 * 吉尔总控中心 - 宿主环境适配层 (HostAdapter)
 * 统一兼容：标准 SillyTavern、TauriTavern 衍生端、以及本地独立沙盒测试页。
 */

const SETTINGS_KEY = 'st_jier_hub';
const FAST_CSS_CACHE_KEY = 'st_jier_hub_fast_css_v1';
const LOCAL_FALLBACK_KEY = 'st_jier_hub_local_backup_v1';

export class HostAdapter {
    constructor() {
        this.baseUrl = new URL('../', import.meta.url).href;
        this.isTauriTavern = typeof window !== 'undefined' && Boolean(window.__TAURITAVERN__);
        this.layoutKit = null;
        this.hostReady = false;
        this._wandObserver = null;
        this._extMountTimer = null;
        this._hostSubscriptions = [];
    }

    /**
     * 获取插件资源绝对 URL（单文件全局脚本模式下优先命中内联离线资源）
     */
    resolveAssetUrl(relativePath) {
        const inlineMap = typeof window !== 'undefined' ? window.__ST_JIER_HUB_INLINE_ASSETS__ : null;
        if (inlineMap && typeof inlineMap[relativePath] === 'string') {
            return inlineMap[relativePath];
        }
        return new URL(relativePath, this.baseUrl).href;
    }

    /**
     * 获取当前宿主类型描述
     */
    getHostName() {
        if (this.isTauriTavern) return 'TauriTavern';
        if (this.getSTContext()) return 'SillyTavern';
        return 'Standalone Sandbox';
    }

    /**
     * 安全读取 SillyTavern 全局上下文
     */
    getSTContext() {
        try {
            if (typeof window !== 'undefined' && window.SillyTavern && typeof window.SillyTavern.getContext === 'function') {
                return window.SillyTavern.getContext();
            }
        } catch (err) {
            console.warn('[吉尔总控中心] 读取 SillyTavern 上下文失败:', err);
        }
        return null;
    }

    /**
     * 等待宿主就绪（兼容 TauriTavern 异步 ready 与标准 ST）
     */
    async waitForHostReady(timeoutMs = 5000) {
        if (this.hostReady) return;

        // 1. 等待 DOM 基础就绪
        if (document.readyState === 'loading') {
            await new Promise((resolve) => {
                document.addEventListener('DOMContentLoaded', resolve, { once: true });
            });
        }

        // 2. TauriTavern 宿主异步就绪等待（带超时防卡死）
        if (typeof window !== 'undefined' && window.__TAURITAVERN__) {
            this.isTauriTavern = true;
            const readyPromise = window.__TAURITAVERN__?.ready ?? window.__TAURITAVERN_MAIN_READY__;
            if (readyPromise && typeof readyPromise.then === 'function') {
                await Promise.race([
                    readyPromise.catch(() => null),
                    new Promise((r) => setTimeout(r, timeoutMs)),
                ]);
            }
            // 可选尝试加载 TauriTavern 的 layout-kit.js（不存在时静默降级）
            try {
                const mod = await import('/scripts/tauritavern/layout-kit.js');
                if (mod) {
                    this.layoutKit = mod;
                    if (typeof mod.waitForHostReady === 'function') {
                        await Promise.race([
                            mod.waitForHostReady().catch(() => null),
                            new Promise((r) => setTimeout(r, 1500)),
                        ]);
                    }
                }
            } catch {
                // 非 TauriTavern 或该版本无 layout-kit 时静默跳过
            }
        }

        this.hostReady = true;
    }

    /**
     * 为弹窗/浮窗应用 TauriTavern Surface 提示（标准 ST 下无操作）
     */
    applyTauriSurface(el, surfaceType = 'FreeWindow') {
        if (!this.isTauriTavern || !el) return;
        try {
            if (this.layoutKit?.applySurface && this.layoutKit?.SURFACE) {
                const targetSurface = this.layoutKit.SURFACE[surfaceType] || this.layoutKit.SURFACE.FREE_WINDOW;
                if (targetSurface) {
                    this.layoutKit.applySurface(el, targetSurface);
                }
            }
        } catch {
            // 忽略衍生端 API 版本差异
        }
    }

    /**
     * 同步读取零闪屏预注入 CSS 缓存（毫秒级执行，不等待异步上下文）
     */
    readFastCssCache() {
        try {
            return window.localStorage.getItem(FAST_CSS_CACHE_KEY) || '';
        } catch {
            return '';
        }
    }

    /**
     * 写入零闪屏预注入 CSS 缓存
     */
    writeFastCssCache(cssText) {
        try {
            if (!cssText) {
                window.localStorage.removeItem(FAST_CSS_CACHE_KEY);
            } else {
                window.localStorage.setItem(FAST_CSS_CACHE_KEY, cssText);
            }
        } catch {
            // 隐私模式下忽略 localStorage 失败
        }
    }

    /**
     * 读取持久化配置对象（优先 extensionSettings，降级 localStorage）
     */
    loadRawSettings() {
        const ctx = this.getSTContext();
        if (ctx && ctx.extensionSettings) {
            const bag = ctx.extensionSettings[SETTINGS_KEY];
            if (bag && typeof bag === 'object') {
                return bag;
            }
        }
        try {
            const raw = window.localStorage.getItem(LOCAL_FALLBACK_KEY);
            if (raw) return JSON.parse(raw);
        } catch {
            // 忽略损坏数据
        }
        return null;
    }

    /**
     * 写入持久化配置对象
     */
    saveRawSettings(data) {
        const ctx = this.getSTContext();
        if (ctx && ctx.extensionSettings) {
            ctx.extensionSettings[SETTINGS_KEY] = data;
            if (typeof ctx.saveSettingsDebounced === 'function') {
                ctx.saveSettingsDebounced();
            } else if (typeof ctx.saveSettings === 'function') {
                ctx.saveSettings();
            }
        }
        try {
            window.localStorage.setItem(LOCAL_FALLBACK_KEY, JSON.stringify(data));
        } catch {
            // 忽略空间不足
        }
    }

    /**
     * 读取 TauriTavern 独立 KV 存储（用于大图标二进制缓存加速）
     */
    async kvGet(key) {
        try {
            const store = window.__TAURITAVERN__?.api?.store;
            if (store && typeof store.get === 'function') {
                return await store.get(`st_jier_hub:${key}`);
            }
        } catch {
            // 降级到 IndexedDB
        }
        return null;
    }

    /**
     * 写入 TauriTavern 独立 KV 存储
     */
    async kvSet(key, value) {
        try {
            const store = window.__TAURITAVERN__?.api?.store;
            if (store && typeof store.set === 'function') {
                await store.set(`st_jier_hub:${key}`, value);
                return true;
            }
        } catch {
            // 降级到 IndexedDB
        }
        return false;
    }

    /**
     * 删除 TauriTavern 独立 KV 存储项
     */
    async kvDelete(key) {
        try {
            const store = window.__TAURITAVERN__?.api?.store;
            if (store && typeof store.delete === 'function') {
                await store.delete(`st_jier_hub:${key}`);
                return true;
            }
        } catch {
            // 降级
        }
        return false;
    }

    /**
     * 读取内置规则 JSON（单文件全局脚本模式下直接返回离线内联规则，零网络依赖）
     */
    async loadBuiltinRules() {
        const inlineRules = typeof window !== 'undefined' ? window.__ST_JIER_HUB_INLINE_RULES__ : null;
        if (inlineRules && typeof inlineRules === 'object') {
            return JSON.parse(JSON.stringify(inlineRules));
        }
        try {
            const url = this.resolveAssetUrl('rules/builtin-rules.json');
            const res = await fetch(url, { cache: 'no-cache' });
            if (res.ok) {
                return await res.json();
            }
        } catch (err) {
            console.warn('[吉尔总控中心] 加载内置规则失败，将使用空规则集:', err);
        }
        return {
            schemaVersion: 1,
            hardProtectedSelectors: ['#jier-hub-root', '[data-jier-hub-own]'],
            ignoreSelectors: ['#toast-container'],
            knownRules: [],
        };
    }

    /**
     * 订阅酒馆事件（如切角色卡、聊天切换）
     */
    subscribeHostEvents(handlers = {}) {
        const ctx = this.getSTContext();
        if (!ctx || !ctx.eventSource || !ctx.event_types) return;
        const { eventSource, event_types } = ctx;

        const bind = (evt, fn) => {
            if (!evt || typeof fn !== 'function') return;
            eventSource.on(evt, fn);
            this._hostSubscriptions.push({ eventSource, evt, fn });
        };

        if (handlers.onChatChanged) {
            bind(event_types.CHAT_CHANGED, handlers.onChatChanged);
            bind(event_types.CHAT_LOADED, handlers.onChatChanged);
            bind(event_types.CHARACTER_MESSAGE_RENDERED, handlers.onChatChanged);
        }
        if (handlers.onAppReady) {
            bind(event_types.APP_READY, handlers.onAppReady);
        }
    }

    /**
     * 注册斜杠命令 /jierhub（兼容新版 SlashCommandParser 与旧版 registerSlashCommand）
     */
    registerSlashCommand(handler) {
        const ctx = this.getSTContext();
        if (!ctx) return;
        try {
            if (ctx.SlashCommandParser && ctx.SlashCommand && ctx.SlashCommandArgument) {
                const { SlashCommandParser, SlashCommand, SlashCommandArgument, ARGUMENT_TYPE } = ctx;
                SlashCommandParser.addCommandObject(
                    SlashCommand.fromProps({
                        name: 'jierhub',
                        callback: (_namedArgs, unnamedArgs) => {
                            const action = String(unnamedArgs || '').trim().toLowerCase();
                            return handler(action);
                        },
                        unnamedArgumentList: [
                            SlashCommandArgument.fromProps({
                                description: '子命令: open | pickall | dock | release | reset | toggle',
                                typeList: [ARGUMENT_TYPE.STRING],
                                isRequired: false,
                                enumList: ['open', 'pickall', 'dock', 'release', 'reset', 'toggle'],
                            }),
                        ],
                        helpString: '吉尔总控中心快捷命令：/jierhub open（打开面板）| pickall（一键拾取全部悬浮球）| dock（一键收纳）| release（全部放回桌面）| reset（紧急还原）',
                        returns: '执行结果提示',
                    }),
                );
                return;
            }
            if (typeof ctx.registerSlashCommand === 'function') {
                ctx.registerSlashCommand(
                    'jierhub',
                    (_args, value) => handler(String(value || '').trim().toLowerCase()),
                    [],
                    '吉尔总控中心：open | dock | release | reset',
                    true,
                    true,
                );
            }
        } catch (err) {
            console.warn('[吉尔总控中心] 注册斜杠命令失败（不影响主功能）:', err);
        }
    }

    /**
     * 在左下角魔棒菜单 (#extensionsMenu) 注册常驻总控开关与入口
     */
    mountWandMenuEntry({ onTogglePanel, iconUrl }) {
        const tryMount = () => {
            const menu = document.getElementById('extensionsMenu');
            if (!menu) return false;
            if (document.getElementById('jier-hub-wand-item')) return true;

            const item = document.createElement('div');
            item.id = 'jier-hub-wand-item';
            item.className = 'list-group-item flex-container flexGap5 interactable';
            item.setAttribute('data-jier-hub-own', 'true');
            item.setAttribute('tabindex', '0');
            item.title = '打开/关闭 吉尔总控中心';
            item.innerHTML = `
                <img class="jier-wand-icon" src="${iconUrl}" alt="" />
                <span>吉尔总控中心</span>
            `;
            item.addEventListener('click', (e) => {
                e.stopPropagation();
                onTogglePanel();
            });
            menu.prepend(item);
            return true;
        };

        if (!tryMount()) {
            this._wandObserver = new MutationObserver(() => {
                if (tryMount() && this._wandObserver) {
                    this._wandObserver.disconnect();
                    this._wandObserver = null;
                }
            });
            this._wandObserver.observe(document.body, { childList: true, subtree: false });
        }
    }

    /**
     * 在酒馆顶部“扩展设置”抽屉挂载常驻逃生入口
     */
    mountExtensionsDrawerEntry(renderBodyFn) {
        const mountInto = () => {
            const container =
                document.getElementById('extensions_settings2') ||
                document.getElementById('extensions_settings');
            if (!container) return false;
            if (document.getElementById('jier-hub-ext-drawer')) return true;

            const wrapper = document.createElement('div');
            wrapper.id = 'jier-hub-ext-drawer';
            wrapper.className = 'jier-hub-ext-drawer';
            wrapper.setAttribute('data-jier-hub-own', 'true');
            wrapper.innerHTML = `
                <div class="inline-drawer">
                    <div class="inline-drawer-toggle inline-drawer-header">
                        <b>吉尔总控中心（悬浮球全局控制台）</b>
                        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                    </div>
                    <div class="inline-drawer-content" id="jier-hub-ext-drawer-body"></div>
                </div>
            `;
            container.prepend(wrapper);
            const bodyEl = wrapper.querySelector('#jier-hub-ext-drawer-body');
            if (bodyEl && typeof renderBodyFn === 'function') {
                renderBodyFn(bodyEl);
            }
            return true;
        };

        if (!mountInto()) {
            this._extMountTimer = setTimeout(mountInto, 1200);
        }
    }

    /**
     * 清理所有宿主监听与挂载入口（用于酒馆助手脚本关闭/重载时的无痕卸载）
     */
    destroy() {
        if (this._wandObserver) {
            try { this._wandObserver.disconnect(); } catch {}
            this._wandObserver = null;
        }
        if (this._extMountTimer) {
            clearTimeout(this._extMountTimer);
            this._extMountTimer = null;
        }
        for (const { eventSource, evt, fn } of this._hostSubscriptions) {
            try {
                if (typeof eventSource.removeListener === 'function') {
                    eventSource.removeListener(evt, fn);
                } else if (typeof eventSource.off === 'function') {
                    eventSource.off(evt, fn);
                }
            } catch {
                // 忽略事件解绑差异
            }
        }
        this._hostSubscriptions = [];
        document.getElementById('jier-hub-wand-item')?.remove();
        document.getElementById('jier-hub-ext-drawer')?.remove();
        document.getElementById('jier-hub-toast-host')?.remove();
    }

    /**
     * 扫描酒馆“扩展设置”抽屉中所有已安装插件的折叠页标题
     */
    listExtensionDrawers() {
        const roots = [
            document.getElementById('extensions_settings'),
            document.getElementById('extensions_settings2'),
        ].filter(Boolean);

        const list = [];
        const seen = new Set();
        for (const root of roots) {
            const drawers = root.querySelectorAll('.inline-drawer');
            for (const drawer of drawers) {
                if (drawer.closest('[data-jier-hub-own="true"]')) continue;
                const header = drawer.querySelector('.inline-drawer-header');
                if (!header) continue;
                const title = (header.textContent || '').replace(/\s+/g, ' ').trim();
                if (!title || seen.has(title)) continue;
                seen.add(title);
                list.push({ title, drawer, header });
            }
        }
        return list;
    }

    /**
     * 一键打开酒馆顶部“扩展”抽屉，滚动并展开目标插件的设置页
     */
    openExtensionDrawer(keywords = []) {
        const drawerToggle = document.querySelector('#extensions-settings-button .drawer-toggle');
        const extDrawerContent = document.getElementById('rm_extensions_block');

        // 若扩展主抽屉未打开，先点击展开
        if (drawerToggle && extDrawerContent && extDrawerContent.classList.contains('closedDrawer')) {
            drawerToggle.click();
        }

        const kwList = (Array.isArray(keywords) ? keywords : [keywords])
            .map((k) => String(k || '').trim().toLowerCase())
            .filter(Boolean);

        if (kwList.length === 0) return false;

        const drawers = this.listExtensionDrawers();
        let target = null;
        for (const item of drawers) {
            const lowerTitle = item.title.toLowerCase();
            if (kwList.some((kw) => lowerTitle.includes(kw))) {
                target = item;
                break;
            }
        }

        if (!target) return false;

        setTimeout(() => {
            const content = target.drawer.querySelector('.inline-drawer-content');
            const isHidden =
                content &&
                (window.getComputedStyle(content).display === 'none' || !content.offsetHeight);
            if (isHidden) {
                target.header.click();
            }
            target.drawer.scrollIntoView({ behavior: 'smooth', block: 'center' });
            target.drawer.classList.add('jier-drawer-highlight');
            setTimeout(() => target.drawer.classList.remove('jier-drawer-highlight'), 1800);
        }, 120);

        return true;
    }

    /**
     * 扫描左下角魔棒菜单里的其他插件快捷入口
     */
    listWandMenuItems() {
        const menu = document.getElementById('extensionsMenu');
        if (!menu) return [];
        const items = [];
        for (const child of Array.from(menu.children)) {
            if (child.id === 'jier-hub-wand-item' || child.hasAttribute('data-jier-hub-own')) continue;
            const label = (child.textContent || child.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
            if (!label) continue;
            items.push({
                id: child.id || `wand_${label}`,
                label,
                element: child,
            });
        }
        return items;
    }

    /**
     * 发送轻量 Toast 提示（优先调用酒馆 toastr，降级内部提示条）
     */
    notify(message, type = 'info') {
        try {
            if (typeof window !== 'undefined' && window.toastr && typeof window.toastr[type] === 'function') {
                window.toastr[type](message, '吉尔总控中心');
                return;
            }
        } catch {
            // 降级
        }
        let host = document.getElementById('jier-hub-toast-host');
        if (!host) {
            host = document.createElement('div');
            host.id = 'jier-hub-toast-host';
            host.setAttribute('data-jier-hub-own', 'true');
            document.body.appendChild(host);
        }
        const el = document.createElement('div');
        el.className = `jier-toast jier-toast-${type}`;
        el.textContent = message;
        host.appendChild(el);
        setTimeout(() => el.classList.add('jier-toast-show'), 10);
        setTimeout(() => {
            el.classList.remove('jier-toast-show');
            setTimeout(() => el.remove(), 260);
        }, 2600);
    }
}
