<script setup lang="ts">
import {computed, nextTick, onBeforeUnmount, ref, watch} from "vue";

import type {TagSuggestion, TagValidationItem} from "../shared/contracts";
import type {A1111WeightInfo} from "../shared/tag-parser";
import {
    extractCursorSegment,
    formatTagForDisplaySpace,
    parsePromptTags,
} from "../shared/tag-parser";
import type {StudioStore} from "./studio-store";

const props = withDefaults(defineProps<{
    modelValue?: string;
    store: StudioStore;
    placeholder?: string;
    rows?: number;
    artistOnly?: boolean;
}>(), {
    modelValue: "",
    placeholder: "",
    rows: 3,
    artistOnly: false,
});

const emit = defineEmits<{
    "update:modelValue": [value: string];
}>();

const textareaEl = ref<HTMLTextAreaElement | null>(null);
const focused = ref(false);
const suggestions = ref<TagSuggestion[]>([]);
const selectedIndex = ref(0);
const showDropdown = ref(false);
const validatedMap = ref<Record<string, TagValidationItem>>({});
const validating = ref(false);

let suggestTimer: ReturnType<typeof setTimeout> | null = null;
let validateTimer: ReturnType<typeof setTimeout> | null = null;
let blurTimer: ReturnType<typeof setTimeout> | null = null;
let suggestSeq = 0;
let validateSeq = 0;

onBeforeUnmount(() => {
    if (suggestTimer) clearTimeout(suggestTimer);
    if (validateTimer) clearTimeout(validateTimer);
    if (blurTimer) clearTimeout(blurTimer);
});

const parsedTokens = computed(() => parsePromptTags(props.modelValue ?? ""));

interface UniqueTokenEntry {
    query: string;
    normalized: string;
    hasArtistPrefix: boolean;
    core: string;
    isSpecialSyntax: boolean;
    a1111Weight: A1111WeightInfo | null;
}

const uniqueTokenQueries = computed<UniqueTokenEntry[]>(() => {
    const seen = new Set<string>();
    const out: UniqueTokenEntry[] = [];
    for (const t of parsedTokens.value) {
        const k = t.a1111Weight
            ? "a1111:" + t.core
            : (t.hasArtistPrefix ? "artist:" : "") + t.normalized;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({
            query: k,
            normalized: t.normalized,
            hasArtistPrefix: t.hasArtistPrefix,
            core: t.core,
            isSpecialSyntax: t.isSpecialSyntax,
            a1111Weight: t.a1111Weight,
        });
    }
    return out;
});

const tokenStatusList = computed(() =>
    uniqueTokenQueries.value.map((t) => {
        if (t.isSpecialSyntax) {
            return {
                ...t,
                info: {
                    query: t.query,
                    normalized: t.normalized,
                    status: "valid" as const,
                    canonical: t.core,
                    displayCanonical: t.core,
                    zh: "NAI 语法",
                    category: 5,
                    postCount: 0,
                    source: "local" as const,
                },
            };
        }
        const hit = validatedMap.value[t.query];
        return {
            ...t,
            info: hit ?? null,
        };
    }),
);

const statusCounts = computed(() => {
    let valid = 0;
    let warn = 0;
    let unknown = 0;
    for (const item of tokenStatusList.value) {
        if (item.a1111Weight) {
            warn += 1;
            continue;
        }
        if (!item.info) continue;
        if (item.info.status === "valid") valid += 1;
        else if (item.info.status === "alias" || item.info.status === "deprecated") warn += 1;
        else unknown += 1;
    }
    return {valid, warn, unknown, total: tokenStatusList.value.length};
});

function formatPostCount(cnt: number): string {
    if (!cnt) return "";
    if (cnt >= 1_000_000) return (cnt / 1_000_000).toFixed(1) + "M";
    if (cnt >= 1_000) return (cnt / 1_000).toFixed(1) + "k";
    return String(cnt);
}

function categoryColor(cat: number): string {
    switch (cat) {
        case 1: return "var(--status-warning)"; // Artist
        case 3: return "var(--accent-main)"; // Copyright
        case 4: return "var(--status-success)"; // Character
        case 5: return "var(--text-muted)"; // Meta
        default: return "var(--status-info)"; // General
    }
}

function categoryLabel(cat: number): string {
    switch (cat) {
        case 1: return "画师";
        case 3: return "作品";
        case 4: return "角色";
        case 5: return "元词";
        default: return "通用";
    }
}

function matchBadgeText(m: TagSuggestion["matchType"]): string {
    switch (m) {
        case "acronym": return "首字母";
        case "zh": return "中文";
        case "alias": return "别名";
        case "online": return "在线";
        default: return "";
    }
}

async function runValidation(immediate = false) {
    if (validateTimer) clearTimeout(validateTimer);
    const items = uniqueTokenQueries.value
        .filter((t) => !t.isSpecialSyntax && !t.a1111Weight)
        .map((t) => ({
            query: t.query,
            normalized: t.normalized,
            hasArtistPrefix: t.hasArtistPrefix,
        }));
    if (items.length === 0) {
        validatedMap.value = {};
        return;
    }
    const exec = async () => {
        const seq = ++validateSeq;
        validating.value = true;
        const res = await props.store.validateTags(items, true);
        if (seq !== validateSeq) return;
        const nextMap: Record<string, TagValidationItem> = {};
        for (const r of res) {
            nextMap[r.query] = r;
        }
        validatedMap.value = nextMap;
        validating.value = false;
    };
    if (immediate) {
        void exec();
    } else {
        validateTimer = setTimeout(() => {
            void exec();
        }, 280);
    }
}

function triggerSuggest() {
    if (suggestTimer) clearTimeout(suggestTimer);
    const el = textareaEl.value;
    if (!el || !focused.value) {
        showDropdown.value = false;
        return;
    }
    const text = props.modelValue ?? "";
    const cursor = el.selectionStart ?? text.length;
    const seg = extractCursorSegment(text, cursor);
    if (!seg || !seg.query || seg.query.length < 1) {
        suggestions.value = [];
        showDropdown.value = false;
        return;
    }

    const queryText = seg.hasArtistPrefix ? "artist:" + seg.query : seg.query;
    suggestTimer = setTimeout(async () => {
        const seq = ++suggestSeq;
        const list = await props.store.suggestTags(queryText, 8, props.artistOnly);
        if (seq !== suggestSeq) return;
        suggestions.value = list;
        selectedIndex.value = 0;
        showDropdown.value = focused.value && list.length > 0;
    }, 80);
}

watch(
    () => props.modelValue,
    () => {
        if (focused.value) {
            void runValidation(false);
        }
    },
);

function onFocus() {
    if (blurTimer) {
        clearTimeout(blurTimer);
        blurTimer = null;
    }
    focused.value = true;
    void runValidation(true);
    triggerSuggest();
}

function onBlur() {
    blurTimer = setTimeout(() => {
        focused.value = false;
        showDropdown.value = false;
    }, 140);
}

function onInput(e: Event) {
    const val = (e.target as HTMLTextAreaElement).value;
    emit("update:modelValue", val);
    triggerSuggest();
}

function onKeyup(e: KeyboardEvent) {
    if (["ArrowUp", "ArrowDown", "Enter", "Tab", "Escape"].includes(e.key)) return;
    triggerSuggest();
}

function applySuggestion(item: TagSuggestion) {
    const el = textareaEl.value;
    if (!el) return;
    const text = props.modelValue ?? "";
    const cursor = el.selectionStart ?? text.length;
    const seg = extractCursorSegment(text, cursor);
    if (!seg) return;

    const inserted = formatTagForDisplaySpace(
        item.tag,
        seg.hasArtistPrefix || (props.artistOnly && item.category === 1),
    );
    const hasCommaAfter = seg.end < text.length && text[seg.end] === ",";
    const appendComma = !seg.suffixShell && !hasCommaAfter ? ", " : "";
    const replacedSegment = seg.prefixShell + inserted + seg.suffixShell + appendComma;

    const nextText = text.slice(0, seg.start) + replacedSegment + text.slice(seg.end);
    const nextCursorPos = seg.start + replacedSegment.length;

    emit("update:modelValue", nextText);
    showDropdown.value = false;
    suggestions.value = [];

    void nextTick(() => {
        if (textareaEl.value) {
            textareaEl.value.focus();
            textareaEl.value.setSelectionRange(nextCursorPos, nextCursorPos);
        }
        void runValidation(true);
    });
}

function replaceAliasInPrompt(queryKey: string, canonicalTag: string, hasArtistPrefix: boolean) {
    const text = props.modelValue ?? "";
    const tokens = parsePromptTags(text);
    const replacement = formatTagForDisplaySpace(canonicalTag, hasArtistPrefix);
    let nextText = text;
    for (let i = tokens.length - 1; i >= 0; i -= 1) {
        const t = tokens[i]!;
        if (t.a1111Weight) continue;
        const tk = (t.hasArtistPrefix ? "artist:" : "") + t.normalized;
        if (tk === queryKey) {
            const seg = t.prefixShell + replacement + t.suffixShell;
            nextText = nextText.slice(0, t.start) + seg + nextText.slice(t.end);
        }
    }
    if (nextText !== text) {
        emit("update:modelValue", nextText);
        void runValidation(true);
    }
}

function convertA1111InPrompt(rawCore: string, info: A1111WeightInfo) {
    const text = props.modelValue ?? "";
    const tokens = parsePromptTags(text);
    const naiSyntax = `${info.weight}::${info.inner}::`;
    let nextText = text;
    for (let i = tokens.length - 1; i >= 0; i -= 1) {
        const t = tokens[i]!;
        if (t.a1111Weight && t.core === rawCore) {
            const seg = t.prefixShell + naiSyntax + t.suffixShell;
            nextText = nextText.slice(0, t.start) + seg + nextText.slice(t.end);
        }
    }
    if (nextText !== text) {
        emit("update:modelValue", nextText);
        void runValidation(true);
    }
}

function onPillClick(item: (typeof tokenStatusList.value)[number]) {
    if (item.a1111Weight) {
        convertA1111InPrompt(item.core, item.a1111Weight);
        return;
    }
    if (item.info?.status === "alias") {
        replaceAliasInPrompt(item.query, item.info.canonical, item.hasArtistPrefix);
    }
}

function onKeydown(e: KeyboardEvent) {
    if (!showDropdown.value || suggestions.value.length === 0) return;

    if (e.key === "ArrowDown") {
        e.preventDefault();
        selectedIndex.value = (selectedIndex.value + 1) % suggestions.value.length;
    } else if (e.key === "ArrowUp") {
        e.preventDefault();
        selectedIndex.value = (selectedIndex.value - 1 + suggestions.value.length) % suggestions.value.length;
    } else if (e.key === "Tab" || e.key === "Enter") {
        const chosen = suggestions.value[selectedIndex.value];
        if (chosen) {
            e.preventDefault();
            applySuggestion(chosen);
        }
    } else if (e.key === "Escape") {
        e.preventDefault();
        showDropdown.value = false;
    }
}
</script>

<template>
    <div class="nai-tag-editor" :class="{'is-focused': focused}">
        <textarea
            ref="textareaEl"
            class="nai-tag-textarea"
            :value="props.modelValue"
            :placeholder="props.placeholder"
            :rows="props.rows"
            spellcheck="false"
            @focus="onFocus"
            @blur="onBlur"
            @input="onInput"
            @click="triggerSuggest"
            @keyup="onKeyup"
            @keydown="onKeydown"
        />

        <!-- 失焦时仅展示极简徽标 -->
        <div v-if="!focused && statusCounts.total > 0" class="nai-tag-mini-summary">
            <span class="mini-ok" title="Danbooru 已收录标签数">{{ statusCounts.valid }}✓</span>
            <span v-if="statusCounts.warn > 0" class="mini-warn" title="别名、已弃用或 A1111 权重语法">{{ statusCounts.warn }}⚠</span>
            <span v-if="statusCounts.unknown > 0" class="mini-unk" title="Danbooru 未收录或自由描述">{{ statusCounts.unknown }}?</span>
        </div>

        <!-- 聚焦时展开：1. 补全列表 -->
        <div v-if="focused && showDropdown && suggestions.length > 0" class="nai-suggest-list">
            <button
                v-for="(item, idx) in suggestions"
                :key="item.tag + '-' + String(idx)"
                type="button"
                class="nai-suggest-item"
                :class="{'is-active': idx === selectedIndex}"
                @mousedown.prevent="applySuggestion(item)"
                @mouseenter="selectedIndex = idx"
            >
                <span class="nai-suggest-dot" :style="{background: categoryColor(item.category)}" :title="categoryLabel(item.category)" />
                <span class="nai-suggest-main">
                    <span class="nai-suggest-en">{{ formatTagForDisplaySpace(item.tag, props.artistOnly && item.category === 1) }}</span>
                    <span v-if="item.zh" class="nai-suggest-zh">{{ item.zh }}</span>
                </span>
                <span class="nai-suggest-meta">
                    <span v-if="matchBadgeText(item.matchType)" class="nai-match-pill">{{ matchBadgeText(item.matchType) }}</span>
                    <span v-if="item.postCount > 0" class="nai-count">{{ formatPostCount(item.postCount) }}</span>
                </span>
            </button>
        </div>

        <!-- 聚焦时展开：2. 实时 Danbooru 校验 + A1111 语法转换 + 中文翻译胶囊条 -->
        <div v-if="focused && tokenStatusList.length > 0" class="nai-tag-pills">
            <div class="nai-tag-pills__head">
                <span class="nai-pills-title">
                    Danbooru 标签核验 ({{ statusCounts.valid }}/{{ statusCounts.total }})
                    <template v-if="validating"> · 核验中…</template>
                </span>
            </div>
            <div class="nai-tag-pills__list">
                <button
                    v-for="item in tokenStatusList"
                    :key="item.query"
                    type="button"
                    class="nai-tag-pill"
                    :class="{
                        'is-valid': !item.a1111Weight && item.info?.status === 'valid',
                        'is-alias': Boolean(item.a1111Weight) || item.info?.status === 'alias',
                        'is-deprecated': !item.a1111Weight && item.info?.status === 'deprecated',
                        'is-unknown': !item.a1111Weight && (!item.info || item.info.status === 'unknown'),
                    }"
                    :title="item.a1111Weight
                        ? `检测到 A1111 权重语法！点击转为 NovelAI 语法：${item.a1111Weight.weight}::${item.a1111Weight.inner}::`
                        : item.info?.status === 'alias'
                            ? `别名！点击替换为标准词：${item.info.displayCanonical}（${item.info.zh || 'Danbooru'}）`
                            : item.info?.status === 'valid'
                                ? (item.isSpecialSyntax
                                    ? 'NovelAI 原生语法'
                                    : `Danbooru 已收录 · ${categoryLabel(item.info.category)} · 贴数 ${formatPostCount(item.info.postCount)}`)
                                : item.info?.status === 'deprecated'
                                    ? '该标签在 Danbooru 已被弃用'
                                    : 'Danbooru 未收录（自由英文短语或拼写有误）'"
                    @mousedown.prevent="onPillClick(item)"
                >
                    <span class="pill-en">{{ item.core }}</span>
                    <template v-if="item.a1111Weight">
                        <span class="pill-arrow">→ {{ item.a1111Weight.weight }}::{{ item.a1111Weight.inner }}::</span>
                        <span class="pill-zh">点此转 NAI 权重</span>
                    </template>
                    <template v-else>
                        <span v-if="item.info?.status === 'alias'" class="pill-arrow">→ {{ item.info.displayCanonical }}</span>
                        <span v-if="item.info?.zh" class="pill-zh">{{ item.info.zh }}</span>
                        <span v-else-if="item.info?.status === 'valid'" class="pill-zh is-muted">
                            {{ categoryLabel(item.info.category) }} {{ formatPostCount(item.info.postCount) }}
                        </span>
                        <span v-else-if="item.info?.status === 'deprecated'" class="pill-zh">已弃用</span>
                        <span v-else-if="item.info?.status === 'unknown'" class="pill-zh is-muted">未收录</span>
                    </template>
                </button>
            </div>
        </div>
    </div>
</template>

<style scoped>
.nai-tag-editor {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
}

.nai-tag-textarea {
    width: 100%;
    box-sizing: border-box;
    padding: var(--space-3) var(--space-4);
    border-radius: var(--radius-control);
    border: 1px solid var(--border-color);
    background: var(--bg-input);
    color: var(--text-main);
    font-family: inherit;
    font-size: var(--text-xs);
    line-height: var(--leading-ui);
    resize: vertical;
    outline: none;
    transition: border-color var(--motion-fast) ease;
}

.nai-tag-textarea:focus {
    border-color: var(--accent-main);
}

.nai-tag-mini-summary {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-3);
    font-size: var(--text-2xs);
    font-family: var(--font-mono);
    line-height: 1;
    opacity: 0.85;
}

.mini-ok {
    color: var(--status-success);
}

.mini-warn {
    color: var(--status-warning);
}

.mini-unk {
    color: var(--text-muted);
}

.nai-suggest-list {
    display: flex;
    flex-direction: column;
    border-radius: var(--radius-control);
    border: 1px solid var(--border-color);
    background: var(--overlay-surface);
    box-shadow: var(--elevation-popover);
    max-height: 220px;
    overflow-y: auto;
    z-index: 10;
}

.nai-suggest-item {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-4);
    border: none;
    border-bottom: 1px solid var(--divider);
    background: transparent;
    color: var(--text-main);
    font-size: var(--text-2xs);
    text-align: left;
    cursor: pointer;
}

.nai-suggest-item:last-child {
    border-bottom: none;
}

.nai-suggest-item.is-active,
.nai-suggest-item:hover {
    background: var(--bg-hover);
}

.nai-suggest-dot {
    width: 7px;
    height: 7px;
    border-radius: var(--radius-pill);
    flex-shrink: 0;
}

.nai-suggest-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
}

.nai-suggest-en {
    font-family: var(--font-mono);
    font-weight: var(--weight-strong);
    color: var(--text-main);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.nai-suggest-zh {
    font-size: var(--text-2xs);
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.nai-suggest-meta {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-shrink: 0;
}

.nai-match-pill {
    padding: 1px var(--space-2);
    border-radius: var(--radius-control);
    font-size: var(--text-2xs);
    background: color-mix(in srgb, var(--accent-main) 14%, transparent);
    color: var(--accent-text);
}

.nai-count {
    font-size: var(--text-2xs);
    font-family: var(--font-mono);
    color: var(--text-muted);
}

.nai-tag-pills {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
    border-radius: var(--radius-control);
    background: var(--bg-subtle);
    border: 1px solid var(--border-color);
}

.nai-tag-pills__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
}

.nai-pills-title {
    font-size: var(--text-2xs);
    color: var(--text-muted);
}

.nai-tag-pills__list {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    max-height: 135px;
    overflow-y: auto;
}

.nai-tag-pill {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-1) var(--space-3);
    border-radius: var(--radius-control);
    border: 1px solid var(--border-color);
    background: var(--bg-panel);
    color: var(--text-main);
    font-size: var(--text-2xs);
    line-height: var(--leading-tight);
    max-width: 100%;
    cursor: default;
}

.nai-tag-pill.is-valid {
    border-color: var(--status-success-border);
    background: var(--status-success-bg);
}

.nai-tag-pill.is-alias {
    border-color: var(--status-warning-border);
    background: var(--status-warning-bg);
    cursor: pointer;
}

.nai-tag-pill.is-deprecated {
    border-color: var(--status-danger-border);
    background: var(--status-danger-bg);
}

.nai-tag-pill.is-unknown {
    border-style: dashed;
    border-color: var(--border-strong);
    opacity: 0.85;
}

.pill-en {
    font-family: var(--font-mono);
    font-weight: var(--weight-strong);
}

.pill-arrow {
    color: var(--status-warning);
    font-family: var(--font-mono);
}

.pill-zh {
    color: var(--text-secondary);
}

.pill-zh.is-muted {
    color: var(--text-muted);
}
</style>
