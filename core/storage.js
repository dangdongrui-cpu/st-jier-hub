/**
 * 吉尔总控中心 - 三层解耦存储与图标压缩库 (StorageManager)
 * 1. 身份档案层 (profiles)：PC 与移动端共享，轻量 JSON
 * 2. 视图布局层 (layouts.desktop / layouts.mobile)：按视口断点分套记忆
 * 3. 二进制图标层 (IconVault)：Canvas 压缩至 128x128 存 IndexedDB / TauriTavern KV，绝不膨胀 settings.json
 */

const IDB_NAME = 'st_jier_hub_icons_db';
const IDB_STORE = 'icons';
const SCHEMA_VERSION = 1;

/** 吉尔总控母球自身在图层排序列表中的虚拟标识 */
export const SELF_LAUNCHER_ID = '__jier_self__';

function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
}

function createDefaultDeviceLayout(isMobile) {
    return {
        launcherMode: 'ball', // 'ball' | 'edge' | 'wand'
        launcherPos: {
            side: 'right',
            topPercent: isMobile ? 68 : 74,
            x: null,
            y: null,
        },
        launcherSize: isMobile ? 48 : 54,
        launcherOpacity: 0.96,
        launcherLayerBand: 'top', // 'low' | 'mid' | 'top'
        launcherOrder: 450,       // 同层级带内顺序（越大越靠上，与普通球 1..450 统一排序）
        launcherEdgeIdleFade: true,
        launcherIdleOpacity: 0.65,
        launcherIdleShrink: false,
        launcherIdleScale: 0.72,
        launcherDockMode: 'native', // 'native'（默认近边吸附） | 'free'（自由停放） | 'snap'（强制自动贴边）
        launcherEdgeTuck: false,    // 贴边半埋（靠左/右屏边闲置时藏入一半，手机端首触先探出防误触）
        panelPos: null,             // { xRatio: number, yRatio: number } | null（总控台窗口自定义位置，按端型独立记忆）
        items: {},
    };
}

export function createDefaultItemLayout(placement = 'dock', order = 0) {
    return {
        placement, // 'dock' | 'desktop' | 'hidden'
        layerBand: 'low', // 'low' | 'mid' | 'top'
        order,
        scale: 1.0,
        idleFade: false,
        idleOpacity: 0.35,
        idleShrink: false,
        idleScale: 0.65,
        dockMode: 'native', // 'native'（原插件默认） | 'free'（自由停放，关原插件贴边/半埋） | 'snap'（吉尔自动贴边）
        edgeTuck: false,    // 贴边半埋（靠左/右屏边闲置藏入一半，手机端首触先探出防误触）
        customPos: null, // { left, top } | null
    };
}

export function createDefaultState() {
    return {
        schemaVersion: SCHEMA_VERSION,
        global: {
            enabled: true,
            discoveryPolicy: 'auto_dock', // 'auto_dock' | 'mark_new' | 'auto_desktop'
            mobileBreakpoint: 768,
            arrangeSide: 'right', // 'right' | 'left'
            arrangeGap: 12,
            arrangeStartTop: 92,
            reduceHiddenGpu: true,
            unifiedTargetPx: 44,
            // 外观与快捷形态配置（极简克制，默认小轮盘无底盘 + 暗黑手绘 + 纯鸟无框）
            quickMode: 'small-wheel', // 'small-wheel' | 'big-wheel' | 'table'
            theme: 'fairy',           // 'fairy' | 'glass' | 'host' | 'paper'
            wheelBackdrop: false,     // 轮盘是否显示毛玻璃底盘与轨道线
            chickFrameless: true,     // 纯鸟无框透明贴纸（关则使用经典圆框徽章）
            showChickBadge: false,    // 是否显示母球右上角数标（默认关，保持纯鸟）
            launcherIcon: {           // 吉尔母球自定义图标（default: 默认小鸡 / upload: 本地上传 / url: 外链图片）
                type: 'default',
                value: '',
            },
            quickScope: 'all',        // 快捷菜单范围：'all'（全部在线受控） | 'dock'（仅已收纳）
            tableView: 'grid',        // 表格式子视图：'grid' | 'list'
            cleanTitles: true,        // 自动精简括号内冗长操作提示语
        },
        profiles: {},
        layouts: {
            desktop: createDefaultDeviceLayout(false),
            mobile: createDefaultDeviceLayout(true),
        },
        ignored: [], // 永久拉黑：{ key, label, selector, shadowHostSelector, innerSelector, addedAt }
        released: [], // 归于自由（退回未拾取态，不自动回抓，点一键拾取全部/点选单个可随时重新拾取）
        customRules: [], // 社区导入或用户导出的规则包
    };
}

/**
 * 独立图标存储库（IndexedDB + TauriTavern KV 可选加速 + 内存热缓存）
 */
class IconVault {
    constructor(host) {
        this.host = host;
        this.cache = new Map();
        this._dbPromise = null;
    }

    _openDB() {
        if (this._dbPromise) return this._dbPromise;
        this._dbPromise = new Promise((resolve) => {
            try {
                const req = window.indexedDB.open(IDB_NAME, 1);
                req.onupgradeneeded = (e) => {
                    const db = e.target.result;
                    if (!db.objectStoreNames.contains(IDB_STORE)) {
                        db.createObjectStore(IDB_STORE);
                    }
                };
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
            } catch {
                resolve(null);
            }
        });
        return this._dbPromise;
    }

    /**
     * 将用户上传图片压缩裁剪为 <= 128x128 轻量 WebP/PNG DataURL（约 5~15KB）
     */
    async compressImageFile(file, maxSize = 128) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () => reject(new Error('读取图片文件失败'));
            reader.onload = () => {
                const img = new Image();
                img.onerror = () => reject(new Error('图片解码失败'));
                img.onload = () => {
                    const canvas = document.createElement('canvas');
                    canvas.width = maxSize;
                    canvas.height = maxSize;
                    const ctx = canvas.getContext('2d');
                    if (!ctx) {
                        reject(new Error('Canvas 不可用'));
                        return;
                    }
                    ctx.clearRect(0, 0, maxSize, maxSize);
                    // 居中自适应缩放保留完整比例
                    const ratio = Math.min(maxSize / img.width, maxSize / img.height);
                    const dw = Math.round(img.width * ratio);
                    const dh = Math.round(img.height * ratio);
                    const dx = Math.round((maxSize - dw) / 2);
                    const dy = Math.round((maxSize - dh) / 2);
                    ctx.imageSmoothingEnabled = true;
                    ctx.imageSmoothingQuality = 'high';
                    ctx.drawImage(img, dx, dy, dw, dh);

                    let dataUrl = canvas.toDataURL('image/webp', 0.84);
                    if (!dataUrl.startsWith('data:image/webp')) {
                        dataUrl = canvas.toDataURL('image/png');
                    }
                    resolve(dataUrl);
                };
                img.src = reader.result;
            };
            reader.readAsDataURL(file);
        });
    }

    async save(iconId, dataUrl) {
        this.cache.set(iconId, dataUrl);
        if (this.host?.isTauriTavern) {
            await this.host.kvSet(`icon:${iconId}`, dataUrl);
        }
        const db = await this._openDB();
        if (!db) return;
        await new Promise((resolve) => {
            try {
                const tx = db.transaction(IDB_STORE, 'readwrite');
                tx.objectStore(IDB_STORE).put(dataUrl, iconId);
                tx.oncomplete = () => resolve();
                tx.onerror = () => resolve();
            } catch {
                resolve();
            }
        });
    }

    async get(iconId) {
        if (!iconId) return null;
        if (this.cache.has(iconId)) return this.cache.get(iconId);
        if (this.host?.isTauriTavern) {
            const kvVal = await this.host.kvGet(`icon:${iconId}`);
            if (kvVal) {
                this.cache.set(iconId, kvVal);
                return kvVal;
            }
        }
        const db = await this._openDB();
        if (!db) return null;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(IDB_STORE, 'readonly');
                const req = tx.objectStore(IDB_STORE).get(iconId);
                req.onsuccess = () => {
                    const val = req.result || null;
                    if (val) this.cache.set(iconId, val);
                    resolve(val);
                };
                req.onerror = () => resolve(null);
            } catch {
                resolve(null);
            }
        });
    }

    async remove(iconId) {
        this.cache.delete(iconId);
        if (this.host?.isTauriTavern) {
            await this.host.kvDelete(`icon:${iconId}`);
        }
        const db = await this._openDB();
        if (!db) return;
        await new Promise((resolve) => {
            try {
                const tx = db.transaction(IDB_STORE, 'readwrite');
                tx.objectStore(IDB_STORE).delete(iconId);
                tx.oncomplete = () => resolve();
                tx.onerror = () => resolve();
            } catch {
                resolve();
            }
        });
    }

    async preloadAll(iconIds = []) {
        await Promise.all(iconIds.map((id) => this.get(id)));
    }
}

export class StorageManager {
    constructor(host) {
        this.host = host;
        this.icons = new IconVault(host);
        this.state = createDefaultState();
        this.listeners = new Set();
        this.currentDevice = this.computeDeviceMode();
    }

    computeDeviceMode() {
        const bp = this.state?.global?.mobileBreakpoint || 768;
        return window.innerWidth <= bp ? 'mobile' : 'desktop';
    }

    /**
     * 监听窗口尺寸变化，在 PC / 移动端断点跨越时触发重新布局
     */
    bindResponsiveWatcher() {
        this.unbindResponsiveWatcher();
        let timer = null;
        this._resizeListener = () => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                const next = this.computeDeviceMode();
                if (next !== this.currentDevice) {
                    this.currentDevice = next;
                    this.emit('device-change', next);
                } else {
                    this.emit('viewport-resize', next);
                }
            }, 140);
        };
        window.addEventListener('resize', this._resizeListener);
    }

    unbindResponsiveWatcher() {
        if (this._resizeListener) {
            window.removeEventListener('resize', this._resizeListener);
            this._resizeListener = null;
        }
    }

    onChange(fn) {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    emit(reason = 'update', payload = null) {
        for (const fn of this.listeners) {
            try {
                fn(reason, payload);
            } catch (err) {
                console.error('[吉尔总控中心] 状态订阅回调异常:', err);
            }
        }
    }

    /**
     * 从宿主载入配置并与默认结构合并
     */
    async load() {
        const raw = this.host.loadRawSettings();
        const defaults = createDefaultState();
        if (raw && typeof raw === 'object') {
            this.state = {
                schemaVersion: SCHEMA_VERSION,
                global: {
                    ...defaults.global,
                    ...(raw.global || {}),
                    launcherIcon: {
                        ...defaults.global.launcherIcon,
                        ...(raw.global?.launcherIcon || {}),
                    },
                },
                profiles: raw.profiles && typeof raw.profiles === 'object' ? deepClone(raw.profiles) : {},
                layouts: {
                    desktop: {
                        ...defaults.layouts.desktop,
                        ...(raw.layouts?.desktop || {}),
                        launcherPos: {
                            ...defaults.layouts.desktop.launcherPos,
                            ...(raw.layouts?.desktop?.launcherPos || {}),
                        },
                        items: { ...(raw.layouts?.desktop?.items || {}) },
                    },
                    mobile: {
                        ...defaults.layouts.mobile,
                        ...(raw.layouts?.mobile || {}),
                        launcherPos: {
                            ...defaults.layouts.mobile.launcherPos,
                            ...(raw.layouts?.mobile?.launcherPos || {}),
                        },
                        items: { ...(raw.layouts?.mobile?.items || {}) },
                    },
                },
                ignored: Array.isArray(raw.ignored) ? deepClone(raw.ignored) : [],
                released: Array.isArray(raw.released) ? deepClone(raw.released) : [],
                customRules: Array.isArray(raw.customRules) ? deepClone(raw.customRules) : [],
            };
        } else {
            this.state = defaults;
        }

        this.currentDevice = this.computeDeviceMode();

        // 兼容迁移：清理 v1.0.4 遗留的 placement:'free'（v1.1.0 起“归于自由”直接释放退回未拾取态）
        for (const dev of ['desktop', 'mobile']) {
            const items = this.state.layouts[dev]?.items || {};
            for (const item of Object.values(items)) {
                if (item && item.placement === 'free') {
                    item.placement = 'desktop';
                }
            }
        }
        // 兼容迁移：清理易变 Vue data-v-* 构建哈希属性，并升级旧版 Shadow DOM 书签球选择器与触发模式
        for (const prof of Object.values(this.state.profiles || {})) {
            if (prof?.fingerprint?.dataAttrs && typeof prof.fingerprint.dataAttrs === 'object') {
                for (const key of Object.keys(prof.fingerprint.dataAttrs)) {
                    if (/^data-v-[0-9a-f]+$/i.test(key)) {
                        delete prof.fingerprint.dataAttrs[key];
                    }
                }
            }
            if (prof?.fingerprint?.shadowHostSelector === '#bbs-app-host') {
                if (/^div\[data-v-/i.test(prof.fingerprint.innerSelector || '')) {
                    prof.fingerprint.innerSelector = '.bbs-orb';
                }
                if (prof.advanced && (!prof.advanced.triggerMode || prof.advanced.triggerMode === 'auto')) {
                    prof.advanced.triggerMode = 'pointer';
                }
            }
            // 兼容自愈：若历史配置同时勾选了「自定义图标 + 隐藏原球边框底色(stripFrame)」与互斥的「桌面保留原视觉」，
            // 自动解除 preserveOriginalVisual，确保自定义贴纸在桌面立即生效
            if (
                prof?.icon &&
                prof.icon.type !== 'original' &&
                prof.icon.value &&
                prof.icon.stripFrame &&
                prof.advanced?.preserveOriginalVisual
            ) {
                prof.advanced.preserveOriginalVisual = false;
            }
        }

        // 预热已上传自定义图标到内存缓存（含各悬浮球与吉尔母球自身图标）
        const iconIds = Object.values(this.state.profiles)
            .filter((p) => p?.icon?.type === 'upload' && p?.icon?.value)
            .map((p) => p.icon.value);
        if (this.state.global?.launcherIcon?.type === 'upload' && this.state.global.launcherIcon.value) {
            iconIds.push(this.state.global.launcherIcon.value);
        }
        if (iconIds.length > 0) {
            await this.icons.preloadAll(iconIds);
        }

        return this.state;
    }

    save(reason = 'update') {
        this.host.saveRawSettings(this.state);
        this.emit(reason);
    }

    getDeviceLayout(device = this.currentDevice) {
        return this.state.layouts[device] || this.state.layouts.desktop;
    }

    /**
     * 确保某个球在双端布局里都有配置条目
     */
    ensureItemLayout(ballId, initialPlacement = null, device = this.currentDevice) {
        const policy = this.state.global.discoveryPolicy;
        const defaultPlacement =
            initialPlacement ||
            (policy === 'auto_dock' ? 'dock' : 'desktop');

        for (const dev of ['desktop', 'mobile']) {
            const layout = this.state.layouts[dev];
            if (!layout.items[ballId]) {
                const existingOrders = Object.values(layout.items).map((x) => x.order || 0);
                const nextOrder = existingOrders.length > 0 ? Math.max(...existingOrders) + 1 : 1;
                layout.items[ballId] = createDefaultItemLayout(defaultPlacement, nextOrder);
            }
        }
        return this.state.layouts[device].items[ballId];
    }

    getItemLayout(ballId, device = this.currentDevice) {
        const layout = this.getDeviceLayout(device);
        return layout.items[ballId] || this.ensureItemLayout(ballId, null, device);
    }

    updateItemLayout(ballId, patch, device = this.currentDevice) {
        const current = this.ensureItemLayout(ballId, null, device);
        Object.assign(current, patch);
        this.save('layout');
    }

    upsertProfile(profile) {
        const prev = this.state.profiles[profile.id];
        this.state.profiles[profile.id] = {
            adapter: 'dom',
            isNew: false,
            icon: { type: 'original', value: '', preserveBadge: true },
            advanced: {
                triggerMode: 'auto',
                elevateLayer: false,
                preserveOriginalVisual: false,
                drawerKeywords: [],
                notes: '',
            },
            createdAt: Date.now(),
            ...(prev || {}),
            ...profile,
            icon: {
                type: 'original',
                value: '',
                preserveBadge: true,
                ...(prev?.icon || {}),
                ...(profile.icon || {}),
            },
            advanced: {
                triggerMode: 'auto',
                elevateLayer: false,
                preserveOriginalVisual: false,
                drawerKeywords: [],
                notes: '',
                ...(prev?.advanced || {}),
                ...(profile.advanced || {}),
            },
            lastSeenAt: Date.now(),
        };
        this.ensureItemLayout(profile.id, profile._initialPlacement || null);
        delete this.state.profiles[profile.id]._initialPlacement;
        this.save('profile');
        return this.state.profiles[profile.id];
    }

    updateProfile(ballId, patch) {
        const prev = this.state.profiles[ballId];
        if (!prev) return null;
        if (patch.icon) {
            prev.icon = { ...prev.icon, ...patch.icon };
            delete patch.icon;
        }
        if (patch.advanced) {
            prev.advanced = { ...prev.advanced, ...patch.advanced };
            delete patch.advanced;
        }
        Object.assign(prev, patch);
        this.save('profile');
        return prev;
    }

    removeProfile(ballId) {
        const prof = this.state.profiles[ballId];
        if (prof?.icon?.type === 'upload' && prof?.icon?.value) {
            this.icons.remove(prof.icon.value);
        }
        delete this.state.profiles[ballId];
        delete this.state.layouts.desktop.items[ballId];
        delete this.state.layouts.mobile.items[ballId];
        this.save('profile-removed');
    }

    addIgnored(entry) {
        if (!entry?.key) return;
        const exists = this.state.ignored.some((item) => item.key === entry.key);
        if (!exists) {
            this.state.ignored.push({
                key: entry.key,
                label: entry.label || entry.selector || entry.key,
                selector: entry.selector || '',
                shadowHostSelector: entry.shadowHostSelector || '',
                innerSelector: entry.innerSelector || '',
                addedAt: Date.now(),
            });
            this.save('ignored');
        }
    }

    removeIgnored(key) {
        this.state.ignored = this.state.ignored.filter((item) => item.key !== key);
        this.save('ignored');
    }

    isIgnored(key, el) {
        const root = el?.getRootNode?.();
        const shadowHost = root instanceof ShadowRoot ? root.host : null;
        return this.state.ignored.some((item) => {
            if (item.key === key) return true;
            if (item.shadowHostSelector && item.innerSelector && shadowHost && el) {
                try {
                    return shadowHost.matches(item.shadowHostSelector) && el.matches(item.innerSelector);
                } catch {
                    return false;
                }
            }
            if (item.selector && el && !shadowHost) {
                try {
                    return el.matches(item.selector);
                } catch {
                    return false;
                }
            }
            if (item.selector && shadowHost) {
                try {
                    return shadowHost.matches(item.selector);
                } catch {
                    return false;
                }
            }
            return false;
        });
    }

    /**
     * 归于自由记录（仅阻止后台自动吸回；用户点“一键拾取全部”或“点选单个”时自动清除并重新纳管）
     */
    addReleased(entry) {
        if (!entry?.key) return;
        const exists = this.state.released.some((item) => item.key === entry.key);
        if (!exists) {
            this.state.released.push({
                key: entry.key,
                label: entry.label || entry.key,
                selector: entry.selector || '',
                shadowHostSelector: entry.shadowHostSelector || '',
                innerSelector: entry.innerSelector || '',
                releasedAt: Date.now(),
            });
            this.save('released');
        }
    }

    removeReleased(key, el = null) {
        const root = el?.getRootNode?.();
        const shadowHost = root instanceof ShadowRoot ? root.host : null;
        const before = this.state.released.length;
        this.state.released = this.state.released.filter((item) => {
            if (item.key === key) return false;
            if (item.shadowHostSelector && item.innerSelector && shadowHost && el) {
                try {
                    if (shadowHost.matches(item.shadowHostSelector) && el.matches(item.innerSelector)) return false;
                } catch {}
            } else if (item.selector && el && !shadowHost) {
                try {
                    if (el.matches(item.selector)) return false;
                } catch {}
            }
            return true;
        });
        if (this.state.released.length !== before) {
            this.save('unreleased');
        }
    }

    clearAllReleased() {
        if (this.state.released.length > 0) {
            this.state.released = [];
            this.save('unreleased-all');
        }
    }

    isReleased(key, el) {
        const root = el?.getRootNode?.();
        const shadowHost = root instanceof ShadowRoot ? root.host : null;
        return this.state.released.some((item) => {
            if (item.key === key) return true;
            if (item.shadowHostSelector && item.innerSelector && shadowHost && el) {
                try {
                    return shadowHost.matches(item.shadowHostSelector) && el.matches(item.innerSelector);
                } catch {
                    return false;
                }
            }
            if (item.selector && el && !shadowHost) {
                try {
                    return el.matches(item.selector);
                } catch {
                    return false;
                }
            }
            return false;
        });
    }

    /**
     * 按图层顺序重新编号当前层级带内的球（支持吉尔总控母球 __jier_self__ 与普通桌面球同台排序，index 0 位于最顶层）
     */
    reorderBand(band, orderedBallIds, device = this.currentDevice) {
        const layout = this.getDeviceLayout(device);
        const total = orderedBallIds.length;
        orderedBallIds.forEach((id, idx) => {
            const nextOrder = total - idx;
            if (id === SELF_LAUNCHER_ID) {
                layout.launcherLayerBand = band;
                layout.launcherOrder = nextOrder;
                return;
            }
            if (!layout.items[id]) this.ensureItemLayout(id, null, device);
            layout.items[id].layerBand = band;
            // 排在列表越靠前，order 值越大（叠放越靠上）
            layout.items[id].order = nextOrder;
        });
        this.save('reorder');
    }

    /**
     * 导出社区适配规则包（仅含识别特征与触发方式，不含个人布局与上传图标）
     */
    exportRulePack() {
        const learnedRules = Object.values(this.state.profiles)
            .filter((p) => p?.fingerprint?.stableSelector || p?.fingerprint?.id || (p?.fingerprint?.inShadow && p?.fingerprint?.innerSelector))
            .map((p) => {
                const fp = p.fingerprint;
                const selectors = [];
                if (fp.inShadow && fp.innerSelector) {
                    selectors.push(fp.innerSelector);
                } else {
                    if (fp.id) selectors.push(`#${CSS.escape(fp.id)}`);
                    if (fp.stableSelector && !selectors.includes(fp.stableSelector)) {
                        selectors.push(fp.stableSelector);
                    }
                }
                return {
                    ruleId: p.matchedRuleId || `community_${p.id}`,
                    name: p.name,
                    ...(fp.inShadow && fp.shadowHostSelector ? { shadowHost: fp.shadowHostSelector } : {}),
                    selectors,
                    triggerMode: p.advanced?.triggerMode || 'auto',
                    preserveOriginalVisual: Boolean(p.advanced?.preserveOriginalVisual),
                    elevateLayer: Boolean(p.advanced?.elevateLayer),
                    drawerKeywords: p.advanced?.drawerKeywords || [],
                    notes: p.advanced?.notes || '',
                };
            });

        // 合并已导入的自定义规则
        const byId = new Map();
        for (const r of this.state.customRules) {
            if (r?.ruleId) byId.set(r.ruleId, r);
        }
        for (const r of learnedRules) {
            if (r.selectors.length > 0) byId.set(r.ruleId, r);
        }

        return {
            type: 'st-jier-hub-rules',
            schemaVersion: SCHEMA_VERSION,
            exportedAt: new Date().toISOString(),
            rules: Array.from(byId.values()),
        };
    }

    /**
     * 导入社区适配规则包（不影响用户个人外观与布局）
     */
    importRulePack(payload) {
        if (!payload || payload.type !== 'st-jier-hub-rules' || !Array.isArray(payload.rules)) {
            throw new Error('无效的社区规则包格式（需为 st-jier-hub-rules）');
        }
        const map = new Map();
        for (const r of this.state.customRules) {
            if (r?.ruleId) map.set(r.ruleId, r);
        }
        let added = 0;
        for (const rule of payload.rules) {
            if (!rule || !Array.isArray(rule.selectors) || rule.selectors.length === 0) continue;
            const id = rule.ruleId || `imported_${Date.now()}_${added}`;
            map.set(id, {
                ruleId: id,
                name: String(rule.name || '社区规则').slice(0, 48),
                selectors: rule.selectors.filter((s) => typeof s === 'string' && s.trim()),
                triggerMode: rule.triggerMode || 'auto',
                preserveOriginalVisual: Boolean(rule.preserveOriginalVisual),
                elevateLayer: Boolean(rule.elevateLayer),
                drawerKeywords: Array.isArray(rule.drawerKeywords) ? rule.drawerKeywords : [],
                notes: String(rule.notes || ''),
            });
            added++;
        }
        this.state.customRules = Array.from(map.values());
        this.save('rules-imported');
        return added;
    }

    /**
     * 导出完整个人备份 JSON
     */
    exportFullBackup() {
        return {
            type: 'st-jier-hub-backup',
            schemaVersion: SCHEMA_VERSION,
            exportedAt: new Date().toISOString(),
            data: deepClone(this.state),
        };
    }

    /**
     * 导入完整个人备份 JSON
     */
    importFullBackup(payload) {
        if (!payload || payload.type !== 'st-jier-hub-backup' || !payload.data) {
            throw new Error('无效的个人备份文件格式（需为 st-jier-hub-backup）');
        }
        const defaults = createDefaultState();
        const incoming = payload.data;
        this.state = {
            schemaVersion: SCHEMA_VERSION,
            global: { ...defaults.global, ...(incoming.global || {}) },
            profiles: incoming.profiles && typeof incoming.profiles === 'object' ? deepClone(incoming.profiles) : {},
            layouts: {
                desktop: {
                    ...defaults.layouts.desktop,
                    ...(incoming.layouts?.desktop || {}),
                    items: { ...(incoming.layouts?.desktop?.items || {}) },
                },
                mobile: {
                    ...defaults.layouts.mobile,
                    ...(incoming.layouts?.mobile || {}),
                    items: { ...(incoming.layouts?.mobile?.items || {}) },
                },
            },
            ignored: Array.isArray(incoming.ignored) ? deepClone(incoming.ignored) : [],
            released: Array.isArray(incoming.released) ? deepClone(incoming.released) : [],
            customRules: Array.isArray(incoming.customRules) ? deepClone(incoming.customRules) : [],
        };
        this.save('backup-restored');
    }

    /**
     * 清理当前未在线的历史离线记录
     */
    pruneOfflineProfiles(onlineBallIdSet) {
        let removed = 0;
        for (const id of Object.keys(this.state.profiles)) {
            if (!onlineBallIdSet.has(id)) {
                this.removeProfile(id);
                removed++;
            }
        }
        return removed;
    }
}
