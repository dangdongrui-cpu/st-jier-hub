/**
 * 吉尔总控中心 - 统一极细线 SVG 图标库、智能标题精简与通用球图标渲染器
 * 让快捷轮盘、表格式卡片与完整控制台共用同一套清晰一致的视觉语言，告别系统 Emoji 割裂感
 */

export function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * 智能精简冗长的按钮提示标题（如「打开悬浮工具控制台（拖动可移动 / 右键切换模式）」->「悬浮工具控制台」）
 * 若精简后过短则自动保留原文，悬停 title 始终展示完整原文
 */
export function formatDisplayTitle(rawName, cleanEnabled = true) {
    const raw = String(rawName || '').trim();
    if (!raw) return '未命名悬浮球';
    if (!cleanEnabled) return raw;

    let text = raw
        // 去除尾部括号内的操作提示（中英文圆括号/方括号）
        .replace(/\s*[（(][^）)]*(?:拖动|拖拽|移动|右键|左键|双击|单击|切换|点击|按住|长按|模式|提示|展开|收起|开关)[^）)]*[）)]\s*$/u, '')
        .replace(/\s*[（(][^）)]{6,}[）)]\s*$/u, '')
        .replace(/\s*[【\[][^】\]]*(?:拖动|拖拽|右键|点击|提示)[^】\]]*[】\]]\s*$/u, '')
        .trim();

    // 剥离多余的动词前缀（如「打开」「显示/隐藏」）
    const stripped = text.replace(/^(?:打开|开启|展开|显示\/隐藏|切换)\s*/u, '').trim();
    if (stripped.length >= 2) {
        text = stripped;
    }

    return text || raw;
}

const SVG_PATHS = {
    gear: '<circle cx="12" cy="12" r="3.1"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    pickAll: '<path d="M12 2v3.5M12 18.5V22M4.93 4.93l2.48 2.48M16.59 16.59l2.48 2.48M2 12h3.5M18.5 12H22M4.93 19.07l2.48-2.48M16.59 7.41l2.48-2.48"/><circle cx="12" cy="12" r="3"/>',
    dock: '<path d="M21 8v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8"/><path d="M2 4h20v4H2z"/><path d="M10 12h4"/>',
    desktop: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
    target: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
    arrange: '<rect x="3" y="4" width="6" height="6" rx="1.5"/><rect x="3" y="14" width="6" height="6" rx="1.5"/><path d="M13 7h8M13 17h8"/>',
    play: '<polygon points="7 5 19 12 7 19 7 5"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/>',
    free: '<path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><path d="M12 2v9"/><path d="m9 5 3-3 3 3"/>',
    ban: '<circle cx="12" cy="12" r="9"/><path d="m5.64 5.64 12.72 12.72"/>',
    close: '<path d="M18 6 6 18M6 6l12 12"/>',
    up: '<path d="m18 15-6-6-6 6"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    back: '<path d="m15 18-6-6 6-6"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    smallWheel: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="4.5" r="1.7"/><circle cx="18.5" cy="8.2" r="1.7"/><circle cx="18.5" cy="15.8" r="1.7"/><circle cx="12" cy="19.5" r="1.7"/><circle cx="5.5" cy="15.8" r="1.7"/><circle cx="5.5" cy="8.2" r="1.7"/>',
    bigWheel: '<circle cx="12" cy="12" r="2.5"/><circle cx="12" cy="12" r="6" stroke-dasharray="2 2.5"/><circle cx="12" cy="12" r="9.5"/>',
    table: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 10h18M9 10v10M15 10v10"/>',
    spark: '<path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z"/>',
    rocket: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09Z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2Z"/>',
    warn: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4M12 17h.01"/>',
    shadow: '<rect x="3" y="3" width="12" height="12" rx="2"/><path d="M9 15v4a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-4"/>',
    wand: '<path d="m15 4-1 2-2 1 2 1 1 2 1-2 2-1-2-1Z"/><path d="m3 21 9-9"/><path d="m12.2 6.2 5.6 5.6"/>',
    puzzle: '<path d="M19.439 7.85c-.049.322.059.648.289.878l1.568 1.568c.47.47.706 1.087.706 1.704s-.235 1.233-.706 1.704l-1.611 1.611a.98.98 0 0 1-.837.276c-.47-.07-.802-.48-.968-.925a2.501 2.501 0 1 0-3.214 3.214c.446.166.855.497.925.968a.979.979 0 0 1-.276.837l-1.61 1.61a2.404 2.404 0 0 1-1.705.707 2.402 2.402 0 0 1-1.704-.706l-1.568-1.568a1.026 1.026 0 0 0-.877-.29c-.493.074-.84.504-1.02.968a2.5 2.5 0 1 1-3.237-3.237c.464-.18.894-.527.967-1.02a1.026 1.026 0 0 0-.289-.877l-1.568-1.568A2.402 2.402 0 0 1 1.998 12c0-.617.236-1.234.706-1.704L4.23 8.77c.24-.24.581-.353.917-.303.515.077.877.528 1.073 1.01a2.5 2.5 0 1 0 3.259-3.259c-.482-.196-.933-.558-1.01-1.073-.05-.336.062-.676.303-.917l1.525-1.525A2.402 2.402 0 0 1 12 2c.617 0 1.234.236 1.704.706l1.568 1.568c.23.23.556.338.877.29.493-.074.84-.504 1.02-.968a2.5 2.5 0 1 1 3.237 3.237c-.464.18-.894.527-.967 1.02Z"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>',
    trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    reset: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    phone: '<rect x="6" y="2" width="12" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/>',
    monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>',
    layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
    palette: '<circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2Z"/>',
    edgeBar: '<rect x="16" y="4" width="5" height="16" rx="2.5"/><path d="M3 12h9M8 8l4 4-4 4"/>',
    check: '<polyline points="20 6 9 17 4 12"/>',
    recenter: '<path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4"/><circle cx="12" cy="12" r="2.2"/>',
};

export function svgIcon(name, size = 14, extraClass = '') {
    const d = SVG_PATHS[name] || SVG_PATHS.spark;
    const cls = extraClass ? `jier-svg ${extraClass}` : 'jier-svg';
    return `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
}

/**
 * 通用悬浮球图标 HTML 渲染（控制台与三大快捷形态共用）
 */
export function renderBallIconHtml(profile, detector, storage) {
    const icon = profile?.icon || { type: 'original' };
    if (icon.type === 'emoji' && icon.value) {
        return `<span class="jier-ic-emoji">${escapeHtml(icon.value)}</span>`;
    }
    if (icon.type === 'fa' && icon.value) {
        return `<i class="${escapeHtml(icon.value)} jier-ic-fa"></i>`;
    }
    if (icon.type === 'url' && icon.value) {
        return `<img class="jier-ic-img jier-ic-custom" src="${escapeHtml(icon.value)}" alt="" draggable="false" />`;
    }
    if (icon.type === 'upload' && icon.value) {
        const cached = storage?.icons?.cache?.get(icon.value);
        if (cached) {
            return `<img class="jier-ic-img jier-ic-custom" src="${cached}" alt="" draggable="false" />`;
        }
        return `<span class="jier-ic-svg" data-jier-async-icon="${escapeHtml(icon.value)}">${svgIcon('image', 16)}</span>`;
    }

    // 原球视觉提取预览（优先读取内存无损预览，避免大 Base64 写入 settings.json）
    const prev = detector?.runtimePreviews?.get(profile?.id) || profile?.originalPreview;
    const fgStyle = prev?.fg ? ` style="color:${escapeHtml(prev.fg)};"` : '';
    if (prev?.kind === 'img' && prev.value) {
        return `<img class="jier-ic-img" src="${escapeHtml(prev.value)}" alt="" draggable="false" />`;
    }
    if (prev?.kind === 'fa' && prev.value) {
        return `<i class="${escapeHtml(prev.value)} jier-ic-fa"${fgStyle}></i>`;
    }
    if (prev?.kind === 'svg' && prev.value) {
        return `<span class="jier-ic-svg"${fgStyle}>${prev.value}</span>`;
    }
    const cleanName = formatDisplayTitle(profile?.name, true);
    const fallbackChar = prev?.value || Array.from(cleanName || '球')[0] || '球';
    return `<span class="jier-ic-text"${fgStyle}>${escapeHtml(fallbackChar)}</span>`;
}

/**
 * 异步回填 IndexedDB / KV 中的本地上传压缩图标
 */
export function hydrateAsyncIcons(container, storage) {
    if (!container || !storage?.icons) return;
    const nodes = container.querySelectorAll('[data-jier-async-icon]');
    nodes.forEach((node) => {
        const iconId = node.getAttribute('data-jier-async-icon');
        storage.icons.get(iconId).then((dataUrl) => {
            if (dataUrl && node.isConnected) {
                const img = document.createElement('img');
                img.className = 'jier-ic-img jier-ic-custom';
                img.src = dataUrl;
                img.alt = '';
                img.draggable = false;
                node.replaceWith(img);
            }
        });
    });
}
