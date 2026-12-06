/**
 * 吉尔总控中心 - 悬浮球探测引擎、多维指纹与手动拾取器 (BallDetector)
 * 特性：
 * - 轻量顶层 MutationObserver（绝不深度监听 #chat 流式输出）
 * - 三道漏斗过滤（硬保护白名单 + 忽略黑名单 + 1.5s 停留时长门槛）
 * - 多维复合指纹（严格剔除动态跳动数字/文字）
 * - 层叠上下文锁死检测（提示是否开启“层级突破”）
 * - 交互式元素拾取器（Element Picker）
 */

const STABILITY_DELAY_MS = 1500;
const DYNAMIC_CLASS_RE = /^(active|open|opened|closed|hover|focus|focused|selected|dragging|drag|visible|hidden|show|hide|expanded|collapsed|animate|animated|pulse|spin|jier-.*|css-[a-z0-9]{5,}|sc-[a-zA-Z0-9]{5,}|_[a-zA-Z0-9]{6,})$/i;
const RANDOM_ID_SUFFIX_RE = /[-_][0-9a-f]{6,}$|[-_]\d{6,}$/i;

/** 深度扫描时整棵子树直接跳过的酒馆核心容器（既保护原生 UI，又彻底避开 #chat 长文本遍历） */
const PROTECTED_SUBTREE_SELECTORS = [
    '[data-jier-hub-own="true"]',
    '#jier-hub-root',
    '#chat',
    '#top-bar',
    '#top-settings-holder',
    '#rm_extensions_block',
    '#extensions_settings',
    '#extensions_settings2',
    '#extensionsMenu',
    '#options',
    '#send_form',
    '#left-nav-panel',
    '#right-nav-panel',
    '#character_popup',
    '#dialogue_popup',
    '#shadow_popup',
    '#world_popup',
    '.drawer-content',
    '.popup',
    '.popup-overlay',
];

function simpleHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
}

function cleanStaticLabel(text) {
    if (!text) return '';
    // 剔除动态数字、百分比、k/M 等计数单位
    return String(text)
        .replace(/\b\d+(\.\d+)?[kKmM%]?\b/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 32);
}

export class BallDetector {
    constructor({ host, storage, builtinRules }) {
        this.host = host;
        this.storage = storage;
        this.builtinRules = builtinRules || {
            hardProtectedSelectors: [],
            ignoreSelectors: [],
            knownRules: [],
        };

        /** @type {Map<string, HTMLElement>} ballId -> 当前在线的 DOM 元素 */
        this.onlineMap = new Map();
        /** @type {Map<string, Object>} ballId -> 仅内存驻留的原球视觉预览（避免大 Base64 写入 settings.json） */
        this.runtimePreviews = new Map();
        /** @type {WeakMap<HTMLElement, string>} DOM 元素 -> ballId */
        this.elementToId = new WeakMap();
        /** @type {Map<HTMLElement, number>} 待观察停留时长的新候选节点 */
        this.pendingTimers = new Map();

        this.htmlObserver = null;
        this.bodyObserver = null;
        this.sheldObserver = null;
        this.rebindPulseTimer = null;
        this.scanTimer = null;
        this.listeners = new Set();
        this.pickerActive = false;
        this._pickerCleanup = null;

        // 预编译合并选择器，避免深度扫描时对每个 DOM 节点循环执行数十次 el.matches()
        this._hardProtectedJoined = this._compileJoinedSelector(this.builtinRules.hardProtectedSelectors);
        this._ignoreJoined = this._compileJoinedSelector(this.builtinRules.ignoreSelectors);
        this._protectedSubtreeJoined = this._compileJoinedSelector(PROTECTED_SUBTREE_SELECTORS);
    }

    _compileJoinedSelector(list = []) {
        const valid = [];
        for (const sel of list || []) {
            if (!sel || typeof sel !== 'string') continue;
            try {
                document.documentElement.matches(sel);
                valid.push(sel);
            } catch {
                // 跳过非法选择器，确保单条错误不会拖垮整组预编译
            }
        }
        return valid.join(', ');
    }

    _matchesJoined(el, joined, fallbackList) {
        if (joined) {
            try {
                return el.matches(joined);
            } catch {
                // 回退逐条
            }
        }
        for (const sel of fallbackList || []) {
            try {
                if (el.matches(sel)) return true;
            } catch {}
        }
        return false;
    }

    _closestJoined(el, joined, fallbackList) {
        if (joined) {
            try {
                return Boolean(el.closest(joined));
            } catch {
                // 回退逐条
            }
        }
        for (const sel of fallbackList || []) {
            try {
                if (el.matches(sel) || el.closest(sel)) return true;
            } catch {}
        }
        return false;
    }

    onChange(fn) {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    emit(reason = 'scan') {
        for (const fn of this.listeners) {
            try {
                fn(reason, this.onlineMap);
            } catch (err) {
                console.error('[吉尔总控中心] 探测回调异常:', err);
            }
        }
    }

    getAllRules() {
        return [
            ...(this.storage.state.customRules || []),
            ...(this.builtinRules.knownRules || []),
        ];
    }

    /**
     * 检查是否属于硬编码保护元素（酒馆核心 UI 与本插件自身）
     */
    isHardProtected(el) {
        if (!el || el.nodeType !== 1) return true;
        if (
            el.tagName === 'HTML' ||
            el.tagName === 'HEAD' ||
            el.tagName === 'BODY' ||
            el.tagName === 'SCRIPT' ||
            el.tagName === 'STYLE' ||
            el.tagName === 'LINK' ||
            el.tagName === 'META'
        ) {
            return true;
        }
        if (el.hasAttribute('data-jier-hub-own') || el.closest('[data-jier-hub-own="true"]')) {
            return true;
        }
        return this._matchesJoined(el, this._hardProtectedJoined, this.builtinRules.hardProtectedSelectors);
    }

    /**
     * 检查是否在静态忽略黑名单中（Toast、右键菜单、常见浏览器插件等）
     */
    isStaticIgnored(el) {
        if (!el || el.nodeType !== 1) return true;
        return this._closestJoined(el, this._ignoreJoined, this.builtinRules.ignoreSelectors);
    }

    /**
     * 获取元素所处的开放式 Shadow DOM 宿主元素（普通文档元素返回 null）
     */
    getShadowHost(el) {
        try {
            const root = el?.getRootNode?.();
            return root instanceof ShadowRoot ? root.host : null;
        } catch {
            return null;
        }
    }

    /**
     * 检查开放式 Shadow DOM 宿主是否属于浏览器扩展（如沉浸式翻译/Grammarly/密码管理器）
     */
    isBrowserExtensionShadow(hostEl) {
        if (!hostEl || !hostEl.shadowRoot) return true;
        if (this.isHardProtected(hostEl) || this.isStaticIgnored(hostEl)) return true;
        try {
            const sr = hostEl.shadowRoot;
            const extNode = sr.querySelector(
                'link[href*="extension://"], img[src*="extension://"], script[src*="extension://"]',
            );
            if (extNode) return true;
            for (const st of sr.querySelectorAll('style')) {
                if (/(?:chrome|edge|moz)-extension:\/\//i.test(st.textContent || '')) return true;
            }
        } catch {
            // 忽略只读异常
        }
        return false;
    }

    /**
     * 防误抓护栏：判断元素是否位于已展开的对话框或大尺寸实心面板内部（避免误抓弹窗里的关闭钮 ×）
     */
    isInsideVisibleDialogOrLargePanel(el) {
        if (!el || !el.parentElement) return false;
        const rootNode = el.getRootNode();
        const viewportArea = Math.max(1, window.innerWidth * window.innerHeight);
        let cur = el.parentElement;
        while (cur && cur !== document.body && cur !== document.documentElement && cur !== rootNode) {
            if (cur.id === 'sheld' || cur.id === 'movingDivs' || cur.id === 'form_sheld') {
                cur = cur.parentElement;
                continue;
            }
            const role = (cur.getAttribute('role') || '').toLowerCase();
            const isModal = role === 'dialog' || cur.getAttribute('aria-modal') === 'true';
            const cs = window.getComputedStyle(cur);
            if (cs.display !== 'none' && cs.visibility !== 'hidden') {
                if (isModal) return true;
                // 仅针对已展开的浮动弹窗/手机机身面板（fixed/absolute 且可交互实心大面板）排除其内部关闭钮
                if ((cs.position === 'fixed' || cs.position === 'absolute') && cs.pointerEvents !== 'none') {
                    const r = cur.getBoundingClientRect();
                    const areaRatio = (r.width * r.height) / viewportArea;
                    const hasSolidLook =
                        (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') ||
                        (cs.boxShadow && cs.boxShadow !== 'none');
                    if (areaRatio > 0.16 && hasSolidLook) {
                        return true;
                    }
                }
            }
            cur = cur.parentElement;
        }
        return false;
    }

    /**
     * 匹配内置或社区适配规则（支持普通文档与 open Shadow DOM 规则）
     */
    matchRule(el) {
        const rules = this.getAllRules();
        const shadowHost = this.getShadowHost(el);
        for (const rule of rules) {
            if (!Array.isArray(rule.selectors)) continue;
            if (rule.shadowHost) {
                if (!shadowHost) continue;
                try {
                    if (!shadowHost.matches(rule.shadowHost)) continue;
                } catch {
                    continue;
                }
            } else if (shadowHost) {
                continue;
            }
            for (const sel of rule.selectors) {
                try {
                    if (el.matches(sel)) return rule;
                } catch {
                    // 忽略非法选择器
                }
            }
        }
        return null;
    }

    /**
     * 为指定宿主节点计算在主文档中的稳定选择器
     */
    _computeHostSelector(hostEl) {
        if (!hostEl) return '';
        const rawId = (hostEl.id || '').trim();
        if (rawId && !RANDOM_ID_SUFFIX_RE.test(rawId)) {
            return `#${CSS.escape(rawId)}`;
        }
        const tag = hostEl.tagName.toLowerCase();
        const cls = Array.from(hostEl.classList || []).filter((c) => c && !DYNAMIC_CLASS_RE.test(c)).slice(0, 3);
        if (cls.length > 0) {
            const cand = `${tag}.${cls.map((c) => CSS.escape(c)).join('.')}`;
            try {
                if (document.querySelectorAll(cand).length === 1) return cand;
            } catch {}
        }
        if (tag.includes('-')) {
            try {
                if (document.querySelectorAll(tag).length === 1) return tag;
            } catch {}
        }
        return '';
    }

    /**
     * 构建多维复合指纹（支持普通 DOM 与 open Shadow DOM 两段式路径，严格排除跳动数字与动态类名）
     */
    buildFingerprint(el, matchedRule = null) {
        const shadowHost = this.getShadowHost(el);
        const queryRoot = shadowHost ? shadowHost.shadowRoot : document;
        const tag = el.tagName.toLowerCase();
        const rawId = (el.id || '').trim();
        const hasStableId = Boolean(rawId && !RANDOM_ID_SUFFIX_RE.test(rawId));

        const stableClasses = Array.from(el.classList || [])
            .filter((c) => c && !DYNAMIC_CLASS_RE.test(c))
            .slice(0, 5);

        const dataAttrs = {};
        for (const attr of Array.from(el.attributes || [])) {
            if (
                attr.name.startsWith('data-') &&
                !attr.name.startsWith('data-jier-') &&
                !/^data-v-[0-9a-f]+$/i.test(attr.name) &&
                !/^\d+$/.test(attr.value)
            ) {
                dataAttrs[attr.name] = attr.value.slice(0, 40);
                if (Object.keys(dataAttrs).length >= 3) break;
            }
        }

        const ariaLabel = cleanStaticLabel(el.getAttribute('aria-label'));
        const title = cleanStaticLabel(el.getAttribute('title'));

        // 视觉结构特征（图标类名 / img文件名 / svg结构）
        let visualSig = '';
        const img = el.querySelector('img');
        if (img && img.getAttribute('src')) {
            const src = img.getAttribute('src');
            visualSig = src.startsWith('data:')
                ? `imgdata:${simpleHash(src.slice(0, 120))}`
                : `img:${src.split('/').pop()?.split('?')[0] || ''}`;
        } else {
            const fa = el.querySelector('i[class*="fa-"], span[class*="fa-"]');
            if (fa) {
                const faCls = Array.from(fa.classList).filter((c) => c.startsWith('fa-')).sort().join('.');
                visualSig = `fa:${faCls}`;
            } else {
                const svg = el.querySelector('svg');
                if (svg) {
                    const vb = svg.getAttribute('viewBox') || '';
                    const paths = svg.querySelectorAll('path,circle,rect,polygon').length;
                    visualSig = `svg:${vb}:${paths}`;
                }
            }
        }

        const parent = el.parentElement;
        const parentSelector = shadowHost
            ? this._computeHostSelector(shadowHost) || 'shadow'
            : parent === document.documentElement
                ? 'html'
                : parent && parent !== document.body && parent.id
                    ? `#${CSS.escape(parent.id)}`
                    : 'body';

        // 在所属作用域（主文档或 shadowRoot）中生成唯一稳定选择器
        let localSelector = '';
        if (matchedRule && matchedRule.selectors?.length) {
            localSelector = matchedRule.selectors.find((s) => {
                try {
                    return el.matches(s);
                } catch {
                    return false;
                }
            }) || matchedRule.selectors[0];
        } else if (hasStableId) {
            localSelector = `#${CSS.escape(rawId)}`;
        } else if (Object.keys(dataAttrs).length > 0) {
            const [k, v] = Object.entries(dataAttrs)[0];
            const cand = v
                ? `${tag}[${k}="${CSS.escape(v)}"]`
                : `${tag}[${k}]`;
            try {
                if (queryRoot.querySelectorAll(cand).length === 1) localSelector = cand;
            } catch {}
        }
        if (!localSelector && stableClasses.length > 0) {
            const cand = `${tag}.${stableClasses.map((c) => CSS.escape(c)).join('.')}`;
            try {
                if (queryRoot.querySelectorAll(cand).length === 1) {
                    localSelector = cand;
                } else if (!shadowHost && parentSelector !== 'body') {
                    const scoped = `${parentSelector} ${cand}`;
                    if (document.querySelectorAll(scoped).length === 1) localSelector = scoped;
                }
            } catch {}
        }
        if (!localSelector && ariaLabel && el.getAttribute('aria-label')) {
            const cand = `${tag}[aria-label="${CSS.escape(el.getAttribute('aria-label'))}"]`;
            try {
                if (queryRoot.querySelectorAll(cand).length === 1) localSelector = cand;
            } catch {}
        }
        if (!localSelector && title && el.getAttribute('title')) {
            const cand = `${tag}[title="${CSS.escape(el.getAttribute('title'))}"]`;
            try {
                if (queryRoot.querySelectorAll(cand).length === 1) localSelector = cand;
            } catch {}
        }

        const inShadow = Boolean(shadowHost);
        const shadowHostSelector = inShadow
            ? (matchedRule?.shadowHost || this._computeHostSelector(shadowHost))
            : '';
        const innerSelector = inShadow ? localSelector : '';
        const stableSelector = inShadow ? '' : localSelector;

        // 生成稳定 ID 键
        const keyParts = matchedRule
            ? [`rule:${matchedRule.ruleId}`]
            : inShadow
                ? [
                    `sh:${shadowHostSelector}`,
                    `in:${innerSelector || tag}`,
                    `cls:${stableClasses.sort().join('.')}`,
                    `aria:${ariaLabel || title}`,
                ]
                : hasStableId
                    ? [`id:${rawId}`]
                    : [
                        `tag:${tag}`,
                        `cls:${stableClasses.sort().join('.')}`,
                        `data:${JSON.stringify(dataAttrs)}`,
                        `aria:${ariaLabel || title}`,
                        `vis:${visualSig}`,
                        `par:${parentSelector}`,
                    ];

        const ballId = `ball_${simpleHash(keyParts.join('|'))}`;

        return {
            ballId,
            id: hasStableId ? rawId : '',
            tag,
            stableClasses,
            dataAttrs,
            ariaLabel,
            title,
            visualSig,
            parentSelector,
            stableSelector,
            inShadow,
            shadowHostSelector,
            innerSelector,
        };
    }

    /**
     * 尝试把 DOM 元素与已有 profile 匹配（支持跨刷新识别无 ID 球与 Shadow DOM 两段式路径）
     * 严格禁止模糊评分把已在线悬浮球的父容器（如 DIV.bbs-root）误匹配成悬浮球本身！
     */
    findMatchingProfileId(el, fp, { allowFuzzy = true } = {}) {
        const profiles = this.storage.state.profiles;

        const isAncestorOfLiveBall = (id) => {
            const liveEl = this.onlineMap.get(id);
            return Boolean(liveEl && liveEl.isConnected && liveEl !== el && el.contains(liveEl));
        };

        if (profiles[fp.ballId] && !isAncestorOfLiveBall(fp.ballId)) {
            const exactProf = profiles[fp.ballId];
            const epfp = exactProf?.fingerprint;
            const exactSelectorMismatch =
                (epfp?.inShadow && epfp.innerSelector && !this._safeMatches(el, epfp.innerSelector)) ||
                (!epfp?.inShadow && epfp?.stableSelector && !this._safeMatches(el, epfp.stableSelector));
            if (!exactSelectorMismatch) return fp.ballId;
        }

        // 第一轮：优先严格精确匹配（Shadow 两段选择器 / 主文档 ID 或 stableSelector）
        for (const [id, prof] of Object.entries(profiles)) {
            const pfp = prof.fingerprint;
            if (!pfp || Boolean(pfp.inShadow) !== Boolean(fp.inShadow)) continue;
            if (isAncestorOfLiveBall(id)) continue;

            if (pfp.inShadow) {
                if (
                    pfp.shadowHostSelector &&
                    fp.shadowHostSelector &&
                    pfp.shadowHostSelector === fp.shadowHostSelector &&
                    pfp.innerSelector &&
                    ((fp.innerSelector && pfp.innerSelector === fp.innerSelector) || this._safeMatches(el, pfp.innerSelector))
                ) {
                    return id;
                }
            } else {
                if (pfp.id && fp.id && pfp.id === fp.id) return id;
                if (pfp.stableSelector && this._safeMatches(el, pfp.stableSelector)) {
                    return id;
                }
            }
        }

        if (!allowFuzzy) return null;

        // 第二轮：无 ID 脚本球模糊多维评分（仅允许真正的定位元素参与，绝不让静态父容器借子元素 SVG 劫持）
        let csPos = '';
        try {
            csPos = window.getComputedStyle(el).position;
        } catch {}
        if (fp.inShadow ? csPos !== 'fixed' : (csPos !== 'fixed' && csPos !== 'absolute')) {
            return null;
        }

        for (const [id, prof] of Object.entries(profiles)) {
            const pfp = prof.fingerprint;
            if (!pfp || Boolean(pfp.inShadow) !== Boolean(fp.inShadow)) continue;

            // 该档案已有在线活节点时，禁止模糊评分强抢给另一个元素
            const liveEl = this.onlineMap.get(id);
            if (liveEl && liveEl.isConnected && liveEl !== el) continue;

            // 若目标元素内部包含真正匹配该档案选择器的子节点，说明 el 只是外层包裹壳，绝不误匹配！
            if (pfp.inShadow && pfp.innerSelector) {
                if (pfp.shadowHostSelector && fp.shadowHostSelector && pfp.shadowHostSelector !== fp.shadowHostSelector) continue;
                try {
                    if (!el.matches(pfp.innerSelector) && el.querySelector(pfp.innerSelector)) continue;
                } catch {}
            } else if (!pfp.inShadow && pfp.stableSelector) {
                try {
                    if (!el.matches(pfp.stableSelector) && el.querySelector(pfp.stableSelector)) continue;
                } catch {}
            }

            let score = 0;
            let hasIntrinsicMatch = false;
            if (pfp.tag === fp.tag) score += 1;
            if (pfp.parentSelector === fp.parentSelector) score += 1;
            if (pfp.visualSig && fp.visualSig && pfp.visualSig === fp.visualSig) score += 3;
            if (pfp.ariaLabel && fp.ariaLabel && pfp.ariaLabel === fp.ariaLabel) {
                score += 4;
                hasIntrinsicMatch = true;
            }
            if (pfp.title && fp.title && pfp.title === fp.title) {
                score += 4;
                hasIntrinsicMatch = true;
            }
            if (pfp.stableClasses?.length && fp.stableClasses?.length) {
                const overlap = pfp.stableClasses.filter((c) => fp.stableClasses.includes(c)).length;
                if (overlap >= 1 && overlap >= pfp.stableClasses.length * 0.6) {
                    score += 3;
                    hasIntrinsicMatch = true;
                }
            }
            if (score >= 6 && hasIntrinsicMatch) return id;
        }
        return null;
    }

    _safeMatches(el, sel) {
        if (!el || !sel) return false;
        try {
            return el.matches(sel);
        } catch {
            return false;
        }
    }

    /**
     * 从原悬浮球自动提取友好的初始显示名
     */
    inferDisplayName(el, matchedRule) {
        const candidates = [
            el.getAttribute('data-name'),
            el.getAttribute('aria-label'),
            el.getAttribute('title'),
            el.querySelector('[title]')?.getAttribute('title'),
        ].filter(Boolean);

        for (const raw of candidates) {
            const clean = cleanStaticLabel(raw);
            if (clean && clean.length >= 2) return clean;
        }
        if (matchedRule?.name) return matchedRule.name;
        if (el.id && !RANDOM_ID_SUFFIX_RE.test(el.id)) {
            return el.id.replace(/[-_]+/g, ' ').replace(/\b(btn|button|float|floating|ball|fab|toggle)\b/gi, '').trim() || el.id;
        }
        const cls = Array.from(el.classList || []).find((c) => !DYNAMIC_CLASS_RE.test(c));
        if (cls) return cls.replace(/[-_]+/g, ' ').slice(0, 24);
        return `悬浮球 (${el.tagName.toLowerCase()})`;
    }

    /**
     * 从原悬浮球提取在聚合面板中展示的轻量视觉预览
     */
    extractOriginalPreview(el) {
        const preview = { kind: 'text', value: '●', bg: '', fg: '' };
        try {
            const cs = window.getComputedStyle(el);
            if (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') {
                preview.bg = cs.backgroundColor;
            }
            if (cs.color && cs.color !== 'rgba(0, 0, 0, 0)' && cs.color !== 'transparent') {
                preview.fg = cs.color;
            }
            const img = el.querySelector('img');
            if (img && img.src) {
                return { kind: 'img', value: img.src, bg: preview.bg, fg: preview.fg };
            }
            const bgImg = cs.backgroundImage;
            if (bgImg && bgImg.startsWith('url(')) {
                const m = bgImg.match(/url\(["']?(.+?)["']?\)/);
                if (m && m[1]) return { kind: 'img', value: m[1], bg: preview.bg, fg: preview.fg };
            }
            const fa = el.querySelector('i[class*="fa-"], span[class*="fa-"]');
            if (fa) {
                return { kind: 'fa', value: fa.className, bg: preview.bg, fg: preview.fg };
            }
            const svg = el.querySelector('svg');
            if (svg && svg.outerHTML.length < 4000) {
                return { kind: 'svg', value: svg.outerHTML, bg: preview.bg, fg: preview.fg };
            }
            const rawTxt = (el.textContent || '').trim();
            if (rawTxt) {
                const cleaned = rawTxt.replace(/[\d.,kKmM%]+/g, '').trim();
                const chars = Array.from(cleaned || rawTxt).slice(0, 2).join('');
                return { kind: 'text', value: chars || '●', bg: preview.bg, fg: preview.fg };
            }
        } catch {
            // 忽略读取异常
        }
        return preview;
    }

    /**
     * 检测该悬浮球是否被低层级父容器的层叠上下文锁死
     * 若位于 open Shadow DOM 内，StyleEngine 原生对其宿主元素控 z-index，只需检查宿主之上是否被锁死
     */
    detectStackingContextTrap(el) {
        if (!el) return { trapped: false, reason: '' };
        const shadowHost = this.getShadowHost(el);
        const startParent = shadowHost ? shadowHost.parentElement : el.parentElement;
        if (!startParent || startParent === document.body || startParent === document.documentElement) {
            return { trapped: false, reason: '' };
        }
        let cur = startParent;
        while (cur && cur !== document.body && cur !== document.documentElement) {
            const cs = window.getComputedStyle(cur);
            const zNum = parseInt(cs.zIndex, 10);
            const createsContext =
                (cs.position !== 'static' && cs.zIndex !== 'auto' && !Number.isNaN(zNum)) ||
                (cs.transform && cs.transform !== 'none') ||
                (cs.filter && cs.filter !== 'none') ||
                (cs.backdropFilter && cs.backdropFilter !== 'none') ||
                cs.isolation === 'isolate' ||
                parseFloat(cs.opacity) < 1 ||
                (cs.contain && (cs.contain.includes('layout') || cs.contain.includes('paint')));

            if (createsContext) {
                const label = cur.id ? `#${cur.id}` : cur.tagName.toLowerCase();
                const isSharedHostContainer = ['#sheld', '#movingDivs', '#form_sheld', '#top-bar', '#chat'].includes(label);
                return {
                    trapped: true,
                    parentLabel: label,
                    parentZ: Number.isNaN(zNum) ? 'auto' : zNum,
                    isPluginOwnWrapper:
                        !isSharedHostContainer &&
                        (cur.parentElement === document.body || cur.parentElement === document.documentElement),
                    reason: `受父容器 ${label} 层叠上下文限制（z-index: ${cs.zIndex}）`,
                };
            }
            cur = cur.parentElement;
        }
        return { trapped: false, reason: '' };
    }

    /**
     * 检查元素是否位于受保护的核心子树内（深度全页扫描时整棵跳过，绝不误抓酒馆原生按钮）
     */
    isInsideProtectedSubtree(el) {
        if (!el || el.nodeType !== 1) return true;
        return this._closestJoined(el, this._protectedSubtreeJoined, PROTECTED_SUBTREE_SELECTORS);
    }

    /**
     * 判断某元素是否已匹配保存过的档案（避免已被本插件隐藏的旧球/切卡重建球因 pointer-events:none 被误拒）
     * 仅认可精确绑定或精确选择器匹配，严禁静态父容器通过模糊评分混过检测
     */
    isKnownSavedProfileElement(el) {
        if (!el || el.nodeType !== 1 || !el.isConnected) return false;
        const stampedId = el.getAttribute('data-jier-ball-id');
        if (stampedId && this.onlineMap.get(stampedId) === el) return true;
        const fp = this.buildFingerprint(el, this.matchRule(el));
        return Boolean(this.findMatchingProfileId(el, fp, { allowFuzzy: false }));
    }

    /**
     * 优先重绑已保存的档案节点（同时支持普通 DOM 与 open Shadow DOM 两段式重绑）：
     * 解决角色卡局部脚本悬浮球退出再重进/重绘后，新节点第一时间被隐藏而绕过启发式检测的死锁问题。
     */
    rebindKnownProfiles() {
        const reboundIds = [];
        const profiles = this.storage.state.profiles;
        for (const [ballId, prof] of Object.entries(profiles)) {
            const existing = this.onlineMap.get(ballId);
            if (existing && existing.isConnected) continue;

            const fp = prof?.fingerprint;
            if (!fp) continue;

            // 分支 A：open Shadow DOM 两段式重绑（宿主选择器 -> shadowRoot -> 内部选择器）
            if (fp.inShadow && fp.shadowHostSelector && fp.innerSelector) {
                try {
                    const hosts = document.querySelectorAll(fp.shadowHostSelector);
                    let bound = false;
                    for (const hostEl of hosts) {
                        if (!hostEl.shadowRoot || this.isBrowserExtensionShadow(hostEl)) continue;
                        const inner = hostEl.shadowRoot.querySelector(fp.innerSelector);
                        if (!inner || !inner.isConnected) continue;
                        if (this.storage.isIgnored(ballId, inner) || this.storage.isReleased(ballId, inner)) continue;
                        this.elementToId.set(inner, ballId);
                        this.onlineMap.set(ballId, inner);
                        inner.setAttribute('data-jier-ball-id', ballId);
                        prof.lastSeenAt = Date.now();
                        prof.trapInfo = this.detectStackingContextTrap(inner);
                        reboundIds.push(ballId);
                        bound = true;
                        break;
                    }
                    if (bound) continue;
                } catch {
                    // 忽略非法选择器
                }
            }

            // 分支 B：主文档稳定选择器直接重绑
            const selectorsToTry = [];
            if (fp.stableSelector) selectorsToTry.push(fp.stableSelector);
            if (fp.id) selectorsToTry.push(`#${CSS.escape(fp.id)}`);

            let bound = false;
            for (const sel of selectorsToTry) {
                try {
                    const matched = document.querySelectorAll(sel);
                    for (const el of matched) {
                        if (!el.isConnected || this.isHardProtected(el) || this.isStaticIgnored(el)) continue;
                        if (this.storage.isIgnored(ballId, el) || this.storage.isReleased(ballId, el)) continue;
                        this.elementToId.set(el, ballId);
                        this.onlineMap.set(ballId, el);
                        el.setAttribute('data-jier-ball-id', ballId);
                        prof.lastSeenAt = Date.now();
                        prof.trapInfo = this.detectStackingContextTrap(el);
                        reboundIds.push(ballId);
                        bound = true;
                        break;
                    }
                } catch {
                    // 忽略非法选择器
                }
                if (bound) break;
            }
        }
        return reboundIds;
    }

    /**
     * 启发式判断某元素是否为悬浮球/悬浮条候选对象
     * 性能优化：先做 O(1) 的 position/display 过滤淘汰 99% 静态 DOM 节点，绝不对普通元素提前触发 buildFingerprint() 全页查询
     */
    isFloatingBallCandidate(el, { relaxed = false, inShadow = false, skipSavedLookup = false, precheckedStyle = null } = {}) {
        if (!el || el.nodeType !== 1 || !el.isConnected) return false;
        const shadowHost = this.getShadowHost(el);
        const insideShadow = inShadow || Boolean(shadowHost);

        // 第 1 道极速 O(1) 过滤：先看定位方式与显示态，瞬间淘汰绝大多数普通排版节点（彻底消除手机端深度扫描卡顿）
        const cs = precheckedStyle || window.getComputedStyle(el);
        const pos = cs.position;
        if (insideShadow) {
            if (pos !== 'fixed') return false;
        } else {
            if (pos !== 'fixed' && pos !== 'absolute') return false;
        }
        if (cs.display === 'none') return false;

        if (shadowHost) {
            if (this.isBrowserExtensionShadow(shadowHost)) return false;
        } else {
            if (this.isHardProtected(el) || this.isStaticIgnored(el)) return false;
        }

        // 命中规则库或已保存的旧档案：直接放行（绝不能因本插件自己施加的 pointer-events:none 或隐藏样式而误拒！）
        if (this.matchRule(el)) return true;
        if (!skipSavedLookup && this.isKnownSavedProfileElement(el)) return true;

        const zNum = parseInt(cs.zIndex, 10);
        if (!insideShadow && pos === 'absolute' && (Number.isNaN(zNum) || zNum < (relaxed ? 8 : 10))) return false;
        if (cs.pointerEvents === 'none') return false;

        // 防误抓护栏：排除位于已展开的对话框或大尺寸实心弹窗内部的关闭钮/子按钮
        if (this.isInsideVisibleDialogOrLargePanel(el)) return false;

        const rect = el.getBoundingClientRect();
        const minSide = relaxed ? 18 : 20;
        const maxW = relaxed ? 340 : 300;
        const maxH = relaxed ? 220 : 180;
        const maxAreaRatio = relaxed ? 0.14 : 0.12;

        if (rect.width < minSide || rect.height < minSide) return false;
        if (rect.width > maxW || rect.height > maxH) return false;
        const viewportArea = Math.max(1, window.innerWidth * window.innerHeight);
        if ((rect.width * rect.height) / viewportArea > maxAreaRatio) return false;

        const hasInteractiveHint =
            cs.cursor === 'pointer' ||
            cs.cursor === 'grab' ||
            cs.cursor === 'move' ||
            el.tagName === 'BUTTON' ||
            el.tagName === 'A' ||
            el.hasAttribute('onclick') ||
            el.getAttribute('role') === 'button' ||
            Boolean(el.querySelector('button, i, svg, img')) ||
            (parseFloat(cs.borderRadius) >= 8 && (Number.isNaN(zNum) ? false : zNum >= 5)) ||
            (!Number.isNaN(zNum) && zNum >= (relaxed ? 20 : 50));

        return hasInteractiveHint;
    }

    /**
     * 通用开放式 Shadow DOM 内部悬浮球扫描（带防误抓护栏与递归嵌套支持）
     */
    collectShadowCandidates(hostEl, { relaxed = false, depth = 0, skipSavedLookup = false } = {}) {
        const found = [];
        if (!hostEl || !hostEl.shadowRoot || depth > 3) return found;
        if (this.isBrowserExtensionShadow(hostEl)) return found;

        const skipTags = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'SVG', 'PATH', 'IFRAME', 'CANVAS', 'VIDEO', 'AUDIO']);
        const sr = hostEl.shadowRoot;

        const walker = document.createTreeWalker(
            sr,
            NodeFilter.SHOW_ELEMENT,
            {
                acceptNode: (node) => {
                    if (skipTags.has(node.tagName)) return NodeFilter.FILTER_REJECT;
                    if (node.hasAttribute('hidden') || node.hasAttribute('data-jier-hub-own')) {
                        return NodeFilter.FILTER_REJECT;
                    }
                    if (node.hasAttribute('data-jier-ball-id')) return NodeFilter.FILTER_REJECT;
                    const cs = window.getComputedStyle(node);
                    if (cs.display === 'none') return NodeFilter.FILTER_REJECT;
                    return NodeFilter.FILTER_ACCEPT;
                },
            },
        );

        let cur = walker.nextNode();
        while (cur) {
            if (cur.shadowRoot) {
                found.push(...this.collectShadowCandidates(cur, { relaxed, depth: depth + 1, skipSavedLookup }));
            }
            if (this.isFloatingBallCandidate(cur, { relaxed, inShadow: true, skipSavedLookup })) {
                found.push(cur);
            }
            cur = walker.nextNode();
        }
        return found;
    }

    /**
     * 一键拾取全部悬浮球（用户显式触发的深度全页 + open Shadow DOM 扫描）：
     * - 穿透 open Shadow DOM 悬浮控件，并带防误抓护栏
     * - 自动重新抓回此前“归于自由（释放）”的球，但依然严格跳过“永久拉黑”项
     * - 预编译剪枝 + 整棵跳过 display:none 隐藏面板，确保手机端毫秒级零卡顿
     */
    deepScanAndPickAll() {
        this.pruneDisconnected();
        const reboundIds = this.rebindKnownProfiles();

        const rawCandidates = [];
        const skipTags = new Set(['HEAD', 'SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'SVG', 'PATH', 'IFRAME', 'CANVAS', 'VIDEO', 'AUDIO']);

        // 从 <html>（documentElement）起遍历并剪枝 <head>：同步覆盖挂载在 <html> 下规避 body transform 的悬浮球与 Shadow DOM 宿主
        const walker = document.createTreeWalker(
            document.documentElement || document.body,
            NodeFilter.SHOW_ELEMENT,
            {
                acceptNode: (node) => {
                    if (skipTags.has(node.tagName)) return NodeFilter.FILTER_REJECT;
                    if (node === document.body) return NodeFilter.FILTER_ACCEPT;
                    if (node.hasAttribute('data-jier-hub-own') || node.hasAttribute('data-jier-ball-id')) {
                        return NodeFilter.FILTER_REJECT;
                    }
                    // 利用预编译合并选择器整棵剪枝受保护子树与忽略列表，避免子节点重复向上爬祖先链
                    if (
                        this._matchesJoined(node, this._protectedSubtreeJoined, PROTECTED_SUBTREE_SELECTORS) ||
                        this._matchesJoined(node, this._ignoreJoined, this.builtinRules.ignoreSelectors)
                    ) {
                        return NodeFilter.FILTER_REJECT;
                    }
                    // 未展开的隐藏面板/模态框整棵剪枝（带 shadowRoot 的宿主保留检查，已知规则球由后置规则直查兜底）
                    if (!node.shadowRoot) {
                        if (node.hasAttribute('hidden') || node.style?.display === 'none') {
                            return NodeFilter.FILTER_REJECT;
                        }
                        if (window.getComputedStyle(node).display === 'none') {
                            return NodeFilter.FILTER_REJECT;
                        }
                    }
                    return NodeFilter.FILTER_ACCEPT;
                },
            },
        );

        let cur = walker.nextNode();
        while (cur) {
            if (cur !== document.body) {
                if (cur.shadowRoot) {
                    rawCandidates.push(...this.collectShadowCandidates(cur, { relaxed: true, skipSavedLookup: true }));
                }
                const cs = window.getComputedStyle(cur);
                if (cs.position === 'fixed' || cs.position === 'absolute') {
                    if (this.isFloatingBallCandidate(cur, { relaxed: true, skipSavedLookup: true, precheckedStyle: cs })) {
                        rawCandidates.push(cur);
                    }
                }
            }
            cur = walker.nextNode();
        }

        // 同时补充命中内置/社区规则的节点（含 Shadow DOM 规则）
        for (const rule of this.getAllRules()) {
            if (rule.shadowHost) {
                try {
                    document.querySelectorAll(rule.shadowHost).forEach((hostEl) => {
                        if (!hostEl.shadowRoot || this.isBrowserExtensionShadow(hostEl)) return;
                        for (const sel of rule.selectors || []) {
                            hostEl.shadowRoot.querySelectorAll(sel).forEach((el) => {
                                if (!el.hasAttribute('data-jier-ball-id')) rawCandidates.push(el);
                            });
                        }
                    });
                } catch {}
            } else {
                for (const sel of rule.selectors || []) {
                    try {
                        document.querySelectorAll(sel).forEach((el) => {
                            if (!el.hasAttribute('data-jier-ball-id') && !this.isHardProtected(el) && !this.isStaticIgnored(el)) {
                                rawCandidates.push(el);
                            }
                        });
                    } catch {}
                }
            }
        }

        // 去重并剔除被其他候选包含的子节点（但若内层是规则命中或 fixed 真球而外层只是普通壳子，优先保留内层真球！）
        const unique = Array.from(new Set(rawCandidates));
        const shadowHostsWithInner = new Set(unique.map((el) => this.getShadowHost(el)).filter(Boolean));
        const hasSpecificInner = (outer) =>
            unique.some(
                (inner) =>
                    inner !== outer &&
                    inner.getRootNode() === outer.getRootNode() &&
                    outer.contains(inner) &&
                    (Boolean(this.matchRule(inner)) || window.getComputedStyle(inner).position === 'fixed'),
            );
        const deduped = unique.filter((el) => {
            if (shadowHostsWithInner.has(el)) return false;
            if (!this.matchRule(el) && hasSpecificInner(el)) return false;
            return !unique.some(
                (other) =>
                    other !== el &&
                    other.getRootNode() === el.getRootNode() &&
                    other.contains(el) &&
                    (Boolean(this.matchRule(other)) || !hasSpecificInner(other)),
            );
        });

        const newIds = [...reboundIds];
        const skippedIgnoredLabels = [];
        for (const el of deduped) {
            if (this.pendingTimers.has(el)) {
                clearTimeout(this.pendingTimers.get(el));
                this.pendingTimers.delete(el);
            }
            const rule = this.matchRule(el);
            const fp = this.buildFingerprint(el, rule);
            if (this.storage.isIgnored(fp.ballId, el)) {
                skippedIgnoredLabels.push(this.inferDisplayName(el, rule));
                continue;
            }

            // 显式点击“一键拾取全部”时，自动解除该球的“归于自由”临时释放标记，使其重新回归管控！
            this.storage.removeReleased(fp.ballId, el);

            const wasOnline = this.onlineMap.has(fp.ballId) || Boolean(this.elementToId.get(el));
            const registeredId = this.registerBallElement(el, { matchedRule: rule });
            if (registeredId && !wasOnline) {
                newIds.push(registeredId);
            }
        }

        this.emit('pick-all');
        return {
            newlyFound: newIds.length,
            totalOnline: this.onlineMap.size,
            newIds,
            skippedIgnored: skippedIgnoredLabels.length,
            skippedIgnoredLabels,
        };
    }

    /**
     * 将确认的悬浮球节点注册进在线表与持久化存储
     */
    registerBallElement(el, { isManual = false, matchedRule = null } = {}) {
        if (!el || !el.isConnected || this.isHardProtected(el)) return null;

        const rule = matchedRule || this.matchRule(el);
        const fp = this.buildFingerprint(el, rule);

        if (!isManual && this.storage.isIgnored(fp.ballId, el)) {
            return null;
        }

        const existingId = this.elementToId.get(el) || this.findMatchingProfileId(el, fp);
        const ballId = existingId || fp.ballId;
        const alreadyKnown = Boolean(this.storage.state.profiles[ballId]);

        // 严格 1 对 1 DOM 归属保护：禁止外层容器覆盖已在线的真实悬浮球，切换新节点时必清旧节点属性
        const prevEl = this.onlineMap.get(ballId);
        if (prevEl && prevEl !== el) {
            if (prevEl.isConnected && !isManual && el.contains(prevEl)) {
                return null;
            }
            try {
                if (prevEl.getAttribute('data-jier-ball-id') === ballId) {
                    prevEl.removeAttribute('data-jier-ball-id');
                }
            } catch {}
            this.elementToId.delete(prevEl);
        }

        this.elementToId.set(el, ballId);
        this.onlineMap.set(ballId, el);
        el.setAttribute('data-jier-ball-id', ballId);

        const policy = this.storage.state.global.discoveryPolicy;
        const initialPlacement = isManual
            ? (policy === 'auto_dock' ? 'dock' : 'desktop')
            : rule?.recommendedPlacement
                ? (policy === 'auto_dock' ? 'dock' : rule.recommendedPlacement)
                : policy === 'auto_dock'
                    ? 'dock'
                    : 'desktop';

        const preview = this.extractOriginalPreview(el);
        this.runtimePreviews.set(ballId, preview);
        // 持久化到 settings.json 时剥离大体积 data: Base64，防止拖慢酒馆保存配置
        const compactPreview =
            preview?.kind === 'img' && typeof preview.value === 'string' && preview.value.startsWith('data:') && preview.value.length > 1024
                ? { kind: 'text', value: Array.from(this.inferDisplayName(el, rule) || '球')[0] || '球', bg: preview.bg || '' }
                : preview;
        const trapInfo = this.detectStackingContextTrap(el);

        if (!alreadyKnown) {
            this.storage.upsertProfile({
                id: ballId,
                name: this.inferDisplayName(el, rule),
                sourceType: isManual ? 'manual' : rule ? 'rule' : 'auto',
                matchedRuleId: rule?.ruleId || null,
                isNew: !isManual && policy === 'mark_new',
                fingerprint: fp,
                originalPreview: compactPreview,
                trapInfo,
                advanced: {
                    triggerMode: rule?.triggerMode || 'auto',
                    elevateLayer: Boolean(rule?.elevateLayer),
                    preserveOriginalVisual: Boolean(rule?.preserveOriginalVisual),
                    drawerKeywords: rule?.drawerKeywords?.length ? rule.drawerKeywords : [this.inferDisplayName(el, rule)],
                    notes: rule?.notes || '',
                },
                _initialPlacement: initialPlacement,
            });
        } else {
            // 已有记录：只刷新在线预览、层叠陷阱与稳定选择器，绝不覆盖用户改好的名字/图标/布局
            const prof = this.storage.state.profiles[ballId];
            prof.lastSeenAt = Date.now();
            prof.originalPreview = compactPreview;
            prof.trapInfo = trapInfo;
            if (!prof.fingerprint?.stableSelector && fp.stableSelector) {
                prof.fingerprint = fp;
            }
            this.storage.ensureItemLayout(ballId);
        }

        return ballId;
    }

    /**
     * 清理已经从 DOM 卸载的离线球
     */
    pruneDisconnected() {
        let changed = false;
        for (const [ballId, el] of Array.from(this.onlineMap.entries())) {
            if (!el || !el.isConnected) {
                this.onlineMap.delete(ballId);
                changed = true;
            }
        }
        return changed;
    }

    /**
     * 执行一次轻量浅层扫描（只看 body 子节点及少数酒馆容器，不碰 #chat 正文）
     */
    scanNow({ immediateForNew = false } = {}) {
        let changed = this.pruneDisconnected();
        if (this.rebindKnownProfiles().length > 0) changed = true;

        const scanRoots = [
            document.documentElement,
            document.body,
            document.getElementById('movingDivs'),
            document.getElementById('sheld'),
            document.getElementById('form_sheld'),
        ].filter(Boolean);

        const candidates = new Set();
        for (const root of scanRoots) {
            for (const child of Array.from(root.children)) {
                if (
                    child.tagName === 'HEAD' ||
                    child.tagName === 'BODY' ||
                    child.id === 'chat' ||
                    child.hasAttribute('data-jier-hub-own')
                ) {
                    continue;
                }
                if (child.shadowRoot) {
                    this.collectShadowCandidates(child, { relaxed: false }).forEach((el) => candidates.add(el));
                }
                candidates.add(child);
                // 对于非 body 容器（含 <html> 直接挂载的轻量外壳及 #sheld 等）再向下看一层，捕获包裹壳内的固定按钮
                if (root !== document.body && child.children.length > 0 && child.children.length <= 12) {
                    for (const grand of Array.from(child.children)) {
                        if (grand.shadowRoot) {
                            this.collectShadowCandidates(grand, { relaxed: false }).forEach((el) => candidates.add(el));
                        }
                        candidates.add(grand);
                    }
                }
            }
        }

        // 同时按已知规则和已保存 profile 选择器主动定向查询（覆盖更深嵌套与 Shadow DOM 已知球）
        for (const rule of this.getAllRules()) {
            if (rule.shadowHost) {
                try {
                    document.querySelectorAll(rule.shadowHost).forEach((hostEl) => {
                        if (!hostEl.shadowRoot || this.isBrowserExtensionShadow(hostEl)) return;
                        for (const sel of rule.selectors || []) {
                            hostEl.shadowRoot.querySelectorAll(sel).forEach((el) => candidates.add(el));
                        }
                    });
                } catch {}
            } else {
                for (const sel of rule.selectors || []) {
                    try {
                        document.querySelectorAll(sel).forEach((el) => candidates.add(el));
                    } catch {}
                }
            }
        }
        for (const prof of Object.values(this.storage.state.profiles)) {
            const fp = prof?.fingerprint;
            if (!fp) continue;
            if (fp.inShadow && fp.shadowHostSelector && fp.innerSelector) {
                try {
                    document.querySelectorAll(fp.shadowHostSelector).forEach((hostEl) => {
                        const inner = hostEl.shadowRoot?.querySelector(fp.innerSelector);
                        if (inner) candidates.add(inner);
                    });
                } catch {}
            } else if (fp.stableSelector) {
                try {
                    document.querySelectorAll(fp.stableSelector).forEach((el) => candidates.add(el));
                } catch {}
            }
        }

        for (const el of candidates) {
            if (!this.isFloatingBallCandidate(el)) continue;

            // 已经在管则跳过
            const knownId = this.elementToId.get(el);
            if (knownId && this.onlineMap.get(knownId) === el) continue;

            const rule = this.matchRule(el);
            const fp = this.buildFingerprint(el, rule);
            // 后台自动扫描：同时跳过永久拉黑和“归于自由（释放）”的元素，绝不擅自把已放生的球再吸回来
            if (this.storage.isIgnored(fp.ballId, el) || this.storage.isReleased(fp.ballId, el)) continue;

            const existingProfileId = this.findMatchingProfileId(el, fp);

            // 旧球或规则库球：0ms 立即接管！
            if (existingProfileId || rule || immediateForNew) {
                const registered = this.registerBallElement(el, { matchedRule: rule });
                if (registered) changed = true;
                continue;
            }

            // 陌生新球：走 1.5s 停留时长漏斗，防止误抓 Toast/瞬时菜单
            if (!this.pendingTimers.has(el)) {
                const timerId = window.setTimeout(() => {
                    this.pendingTimers.delete(el);
                    if (el.isConnected && this.isFloatingBallCandidate(el)) {
                        const registered = this.registerBallElement(el);
                        if (registered) {
                            this.emit('discovered');
                        }
                    }
                }, STABILITY_DELAY_MS);
                this.pendingTimers.set(el, timerId);
            }
        }

        if (changed) {
            this.emit('scan');
        }
        return this.onlineMap;
    }

    /**
     * 启动轻量顶层 DOM 监听（绝不监听 #chat 子树）
     */
    startObserving() {
        this.stopObserving();
        this.scanNow();

        const scheduleScan = () => {
            if (this.scanTimer) return;
            this.scanTimer = window.setTimeout(() => {
                this.scanTimer = null;
                this.scanNow();
            }, 220);
        };

        this.bodyObserver = new MutationObserver((mutations) => {
            let relevant = false;
            for (const m of mutations) {
                if (m.type === 'childList' && (m.addedNodes.length > 0 || m.removedNodes.length > 0)) {
                    for (const n of [...m.addedNodes, ...m.removedNodes]) {
                        if (n.nodeType === 1 && !n.hasAttribute('data-jier-hub-own')) {
                            relevant = true;
                            break;
                        }
                    }
                }
                if (relevant) break;
            }
            if (relevant) scheduleScan();
        });

        // 仅监听 document.body 的直接子节点，彻底避开聊天流式吐字开销
        this.bodyObserver.observe(document.body, { childList: true, subtree: false });

        // 同步轻量监听 document.documentElement (<html>) 直接子节点，捕获挂载在 <html> 下规避 body transform 的悬浮球与 Shadow DOM 宿主
        if (document.documentElement) {
            this.htmlObserver = new MutationObserver((mutations) => {
                for (const m of mutations) {
                    for (const n of [...m.addedNodes, ...m.removedNodes]) {
                        if (
                            n.nodeType === 1 &&
                            n.tagName !== 'HEAD' &&
                            n.tagName !== 'BODY' &&
                            !n.hasAttribute('data-jier-hub-own')
                        ) {
                            scheduleScan();
                            return;
                        }
                    }
                }
            });
            this.htmlObserver.observe(document.documentElement, { childList: true, subtree: false });
        }

        // 同步轻量监听 #sheld 直接子节点（捕获挂载在 #sheld 内的角色卡脚本球）
        const sheldEl = document.getElementById('sheld');
        if (sheldEl) {
            this.sheldObserver = new MutationObserver((mutations) => {
                for (const m of mutations) {
                    for (const n of [...m.addedNodes, ...m.removedNodes]) {
                        if (n.nodeType === 1 && n.id !== 'chat' && !n.hasAttribute('data-jier-hub-own')) {
                            scheduleScan();
                            return;
                        }
                    }
                }
            });
            this.sheldObserver.observe(sheldEl, { childList: true, subtree: false });
        }

        // 极轻量离线档案重绑脉搏：仅当存在已保存但暂未在线的球（如切卡异步延迟渲染的酒馆助手脚本球）时，
        // 每 2.5 秒做一次纯选择器快速检测（耗时 < 0.1ms），彻底杜绝角色卡重进后球失踪
        this.rebindPulseTimer = window.setInterval(() => {
            const totalProfiles = Object.keys(this.storage.state.profiles).length;
            if (totalProfiles === 0) return;
            const pruned = this.pruneDisconnected();
            const hasOffline = totalProfiles > this.onlineMap.size;
            const rebound = hasOffline ? this.rebindKnownProfiles().length > 0 : false;
            if (pruned || rebound) {
                this.emit('rebind');
            }
        }, 2500);
    }

    stopObserving() {
        if (this.htmlObserver) {
            this.htmlObserver.disconnect();
            this.htmlObserver = null;
        }
        if (this.bodyObserver) {
            this.bodyObserver.disconnect();
            this.bodyObserver = null;
        }
        if (this.sheldObserver) {
            this.sheldObserver.disconnect();
            this.sheldObserver = null;
        }
        if (this.rebindPulseTimer) {
            clearInterval(this.rebindPulseTimer);
            this.rebindPulseTimer = null;
        }
        if (this.scanTimer) {
            clearTimeout(this.scanTimer);
            this.scanTimer = null;
        }
        for (const timerId of this.pendingTimers.values()) {
            clearTimeout(timerId);
        }
        this.pendingTimers.clear();
    }

    /**
     * 归于自由（释放回未拾取状态）：
     * 彻底移出已拾取列表、无痕还原原样、不拉入黑名单；
     * 后台自动扫描不会再主动吸回，但点“一键拾取全部”或“点选单个”随时可重新纳管！
     */
    releaseBallToFree(ballId) {
        const el = this.onlineMap.get(ballId);
        const prof = this.storage.state.profiles[ballId];
        if (el) {
            const shadowHost = this.getShadowHost(el);
            if (shadowHost && shadowHost.getAttribute('data-jier-shadow-host-for') === ballId) {
                shadowHost.removeAttribute('data-jier-shadow-host-for');
            }
            el.removeAttribute('data-jier-ball-id');
            this.elementToId.delete(el);
            this.onlineMap.delete(ballId);
        }
        this.runtimePreviews.delete(ballId);
        this.storage.addReleased({
            key: ballId,
            label: prof?.name || ballId,
            selector: prof?.fingerprint?.stableSelector || '',
            shadowHostSelector: prof?.fingerprint?.shadowHostSelector || '',
            innerSelector: prof?.fingerprint?.innerSelector || '',
        });
        this.storage.removeProfile(ballId);
        this.emit('released');
    }

    /**
     * 将元素移出管理并加入永久黑名单（连一键拾取全部也会永远跳过）
     */
    ignoreBall(ballId) {
        const el = this.onlineMap.get(ballId);
        const prof = this.storage.state.profiles[ballId];
        if (el) {
            const shadowHost = this.getShadowHost(el);
            if (shadowHost && shadowHost.getAttribute('data-jier-shadow-host-for') === ballId) {
                shadowHost.removeAttribute('data-jier-shadow-host-for');
            }
            el.removeAttribute('data-jier-ball-id');
            this.elementToId.delete(el);
            this.onlineMap.delete(ballId);
        }
        this.runtimePreviews.delete(ballId);
        this.storage.removeReleased(ballId, el);
        this.storage.addIgnored({
            key: ballId,
            label: prof?.name || ballId,
            selector: prof?.fingerprint?.stableSelector || '',
            shadowHostSelector: prof?.fingerprint?.shadowHostSelector || '',
            innerSelector: prof?.fingerprint?.innerSelector || '',
        });
        this.storage.removeProfile(ballId);
        this.emit('ignored');
    }

    /**
     * 穿透 open Shadow DOM 查找坐标处的真实最内层元素
     */
    deepElementFromPoint(x, y) {
        let el = document.elementFromPoint(x, y);
        let guard = 0;
        while (el && el.shadowRoot && !this.isBrowserExtensionShadow(el) && guard < 4) {
            const inner = el.shadowRoot.elementFromPoint(x, y);
            if (!inner || inner === el) break;
            el = inner;
            guard++;
        }
        return el;
    }

    /**
     * 启动交互式手动元素拾取器（Element Picker，支持穿透 open Shadow DOM 精准命中内部按钮）
     */
    startElementPicker({ onPicked, onCancel } = {}) {
        if (this.pickerActive) this.stopElementPicker();
        this.pickerActive = true;

        const banner = document.createElement('div');
        banner.id = 'jier-picker-banner';
        banner.setAttribute('data-jier-hub-own', 'true');
        banner.innerHTML = `
            <span>🎯 拾取模式：请点击页面上任意想要纳管的悬浮球（支持 Shadow DOM）</span>
            <button type="button" id="jier-picker-cancel">取消 (ESC)</button>
        `;

        const highlight = document.createElement('div');
        highlight.id = 'jier-picker-highlight';
        highlight.setAttribute('data-jier-hub-own', 'true');

        document.body.appendChild(highlight);
        document.body.appendChild(banner);

        let currentTarget = null;

        // 智能向上找到悬浮球根按钮，同时严格不越出所属 ShadowRoot 边界
        const resolvePickTarget = (rawEl) => {
            if (!rawEl || rawEl.nodeType !== 1) return null;
            const shadowHost = this.getShadowHost(rawEl);
            if (shadowHost) {
                if (this.isBrowserExtensionShadow(shadowHost)) return null;
            } else if (this.isHardProtected(rawEl)) {
                return null;
            }

            const rootBoundary = shadowHost ? shadowHost.shadowRoot : document.body;
            let cur = rawEl;
            let best = rawEl;
            let depth = 0;
            while (cur && cur !== rootBoundary && cur !== document.body && cur !== document.documentElement && depth < 6) {
                if (!shadowHost && this.isHardProtected(cur)) break;
                const cs = window.getComputedStyle(cur);
                const r = cur.getBoundingClientRect();
                if ((cs.position === 'fixed' || cs.position === 'absolute') && r.width >= 18 && r.height >= 18 && r.width <= 340 && r.height <= 220) {
                    best = cur;
                    if (cur.parentElement === rootBoundary || cur.parentElement === document.documentElement) break;
                }
                cur = cur.parentElement;
                depth++;
            }
            return best;
        };

        const updateHighlight = (target) => {
            if (!target) {
                highlight.style.display = 'none';
                return;
            }
            const rect = target.getBoundingClientRect();
            highlight.style.display = 'block';
            highlight.style.left = `${rect.left - 3}px`;
            highlight.style.top = `${rect.top - 3}px`;
            highlight.style.width = `${rect.width + 6}px`;
            highlight.style.height = `${rect.height + 6}px`;
        };

        const onPointerMove = (e) => {
            const raw = this.deepElementFromPoint(e.clientX, e.clientY);
            const target = resolvePickTarget(raw);
            currentTarget = target;
            updateHighlight(target);
        };

        const onClickCapture = (e) => {
            if (e.target && e.target.closest?.('#jier-picker-banner')) return;
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();

            const raw = this.deepElementFromPoint(e.clientX, e.clientY) || e.target;
            const target = resolvePickTarget(raw) || currentTarget;
            this.stopElementPicker();

            const shadowHost = target ? this.getShadowHost(target) : null;
            if (!target || (!shadowHost && this.isHardProtected(target))) {
                this.host.notify('该元素属于受保护的酒馆核心界面，无法拾取', 'warning');
                onCancel?.();
                return;
            }

            // 手动点选时自动移出永久黑名单和归于自由记录
            const tempFp = this.buildFingerprint(target, this.matchRule(target));
            this.storage.removeIgnored(tempFp.ballId);
            this.storage.removeReleased(tempFp.ballId, target);

            const ballId = this.registerBallElement(target, { isManual: true });
            if (ballId) {
                this.emit('picked');
                onPicked?.(ballId, target);
            } else {
                onCancel?.();
            }
        };

        const onKeyDown = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                this.stopElementPicker();
                onCancel?.();
            }
        };

        banner.querySelector('#jier-picker-cancel')?.addEventListener('click', () => {
            this.stopElementPicker();
            onCancel?.();
        });

        document.addEventListener('pointermove', onPointerMove, true);
        document.addEventListener('click', onClickCapture, true);
        document.addEventListener('keydown', onKeyDown, true);

        this._pickerCleanup = () => {
            document.removeEventListener('pointermove', onPointerMove, true);
            document.removeEventListener('click', onClickCapture, true);
            document.removeEventListener('keydown', onKeyDown, true);
            banner.remove();
            highlight.remove();
            this.pickerActive = false;
            this._pickerCleanup = null;
        };
    }

    stopElementPicker() {
        if (typeof this._pickerCleanup === 'function') {
            this._pickerCleanup();
        }
    }
}
