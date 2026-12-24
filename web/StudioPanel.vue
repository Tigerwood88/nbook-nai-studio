<script setup lang="ts">
import {computed, ref, watch} from "vue";

import type {ViewContext} from "@notnotype/nb-plugin-sdk/workbench";
import {
    AlertDialog,
    Badge,
    Button,
    CopyButton,
    Field,
    IconButton,
    Input,
    NumberInput,
    SearchSelect,
    Select,
    Switch,
    Tabs,
    Textarea,
} from "@notnotype/nb-plugin-sdk/components";
import ImagePreviewDialog from "./ImagePreviewDialog.vue";

import type {CharCenter, CharacterPreset, HistoryEntry, PresetProfile} from "../shared/contracts";
import {SIZE_PRESETS, snapDimension64} from "../shared/size-presets";
import type {StudioStore} from "./studio-store";
import TagPromptEditor from "./TagPromptEditor.vue";

const props = defineProps<{
    context: ViewContext;
    store: StudioStore;
}>();

const activeTab = ref("generate");
const tabItems = computed(() => [
    {value: "generate", label: "生图", iconClass: "i-lucide-sparkles"},
    {value: "presets", label: "预设与密钥", iconClass: "i-lucide-settings", note: props.store.dirty.value ? "未保存" : undefined},
    {value: "history", label: "历史", iconClass: "i-lucide-history", count: props.store.history.value.length || undefined},
]);

watch(
    () => [activeTab.value, props.store.history.value.length] as const,
    ([tab]) => {
        if (tab === "history") {
            void props.store.loadHistoryThumbs();
        }
    },
);

const sizeOptions = SIZE_PRESETS.map((s) => ({
    value: s.value,
    label: s.label,
    description: s.group === "large" ? "大图" : s.group === "small" ? "草稿" : s.group === "standard" ? "标准" : undefined,
}));

const modelOptions = [
    {value: "nai-diffusion-5-full", label: "NAI Diffusion V5 Full"},
    {value: "nai-diffusion-5-curated", label: "NAI Diffusion V5 Curated"},
    {value: "nai-diffusion-4-5-full", label: "NAI Diffusion V4.5 Full"},
    {value: "nai-diffusion-4-5-curated", label: "NAI Diffusion V4.5 Curated"},
    {value: "nai-diffusion-4-full", label: "NAI Diffusion V4 Full"},
    {value: "nai-diffusion-4-curated", label: "NAI Diffusion V4 Curated"},
    {value: "nai-diffusion-3", label: "NAI Diffusion V3"},
    {value: "__custom__", label: "自定义模型 ID…"},
];

const presetModelValues = new Set(modelOptions.map((m) => m.value).filter((v) => v !== "__custom__"));

const genModelSelect = computed({
    get: () => (presetModelValues.has(props.store.model.value) ? props.store.model.value : "__custom__"),
    set: (v: string) => {
        if (v !== "__custom__") props.store.model.value = v;
        else if (presetModelValues.has(props.store.model.value)) props.store.model.value = "";
    },
});

const samplerOptions = [
    {value: "k_euler_ancestral", label: "Euler Ancestral (k_euler_ancestral)"},
    {value: "k_euler", label: "Euler (k_euler)"},
    {value: "k_dpmpp_2s_ancestral", label: "DPM++ 2S Ancestral"},
    {value: "k_dpmpp_2m_sde", label: "DPM++ 2M SDE"},
    {value: "k_dpmpp_sde", label: "DPM++ SDE"},
    {value: "ddim_v3", label: "DDIM V3"},
];

const noiseOptions = [
    {value: "karras", label: "karras"},
    {value: "exponential", label: "exponential"},
    {value: "polyexponential", label: "polyexponential"},
    {value: "native", label: "native"},
];

const ucPresetOptions = [
    {value: "0", label: "Heavy（强力预设）"},
    {value: "1", label: "Light（轻量预设）"},
    {value: "2", label: "Furry Focus（兽人向）"},
    {value: "3", label: "Human Focus（人物向）"},
    {value: "4", label: "None（关闭内置负面）"},
];

const batchCountOptions = [
    {value: "1", label: "单张（1 张）"},
    {value: "2", label: "连抽 2 张"},
    {value: "3", label: "连抽 3 张"},
    {value: "4", label: "连抽 4 张"},
];

const insertPositionOptions = [
    {value: "end", label: "追加到文件末尾"},
    {value: "after-h1", label: "一级标题正下方（档案规范）"},
];

function parseClampedNum(raw: string, fallback: number, min: number, max: number, roundInt = false): number {
    const trimmed = raw.trim();
    if (!trimmed) return fallback;
    const n = Number(trimmed);
    if (!Number.isFinite(n)) return fallback;
    const c = Math.min(max, Math.max(min, n));
    return roundInt ? Math.round(c) : c;
}

// =========================================================================
// 大图灯箱 (ImagePreviewDialog) 与危险操作二次确认 (AlertDialog)
// =========================================================================
const lightboxOpen = ref(false);
const lightboxSrc = ref("");
const lightboxAlt = ref("");
const lightboxDownloadName = ref("");
const lightboxCopyText = ref("");

function openLightbox(opts: {src: string; alt: string; downloadName?: string; copyText?: string}) {
    if (!opts.src) return;
    lightboxSrc.value = opts.src;
    lightboxAlt.value = opts.alt || "NovelAI 生成图片";
    lightboxDownloadName.value = opts.downloadName ?? "";
    lightboxCopyText.value = opts.copyText ?? "";
    lightboxOpen.value = true;
}

const confirmOpen = ref(false);
const confirmTitle = ref("确认操作");
const confirmDesc = ref("");
const confirmActionLabel = ref("确认");
let pendingConfirmAction: (() => unknown) | null = null;

function askDangerConfirm(title: string, description: string, actionLabel: string, action: () => unknown) {
    confirmTitle.value = title || "确认操作";
    confirmDesc.value = description;
    confirmActionLabel.value = actionLabel || "确认";
    pendingConfirmAction = action;
    confirmOpen.value = true;
}

function handleConfirmed() {
    const fn = pendingConfirmAction;
    pendingConfirmAction = null;
    if (fn) void fn();
}

function handleCancelled() {
    pendingConfirmAction = null;
}

// =========================================================================
// 多套预设快速切换与管理
// =========================================================================
const presetSelectOptions = computed(() =>
    props.store.presets.value.map((p) => ({
        value: p.id,
        label: p.name,
        description: p.defaults.sizePreset === "custom"
            ? `${String(p.defaults.customWidth ?? 832)}×${String(p.defaults.customHeight ?? 1216)}`
            : p.defaults.sizePreset,
    })),
);

const showNewPresetBox = ref(false);
const newPresetName = ref("");

async function handleQuickSaveAsPreset() {
    if (!newPresetName.value.trim()) return;
    const ok = await props.store.createPreset(newPresetName.value, true);
    if (ok) {
        newPresetName.value = "";
        showNewPresetBox.value = false;
    }
}

// Tab 2 预设编辑态
const editingPresetId = ref("");
const tab2NewPresetName = ref("");
const showTab2NewPreset = ref(false);

watch(
    () => [props.store.presets.value, props.store.activePresetId.value] as const,
    ([list, aid]) => {
        if (list.length === 0) {
            editingPresetId.value = "";
        } else if (!list.some((p) => p.id === editingPresetId.value)) {
            editingPresetId.value = aid || list[0]!.id;
        }
    },
    {immediate: true},
);

const editingPreset = computed<PresetProfile | null>(() =>
    props.store.presets.value.find((p) => p.id === editingPresetId.value) ?? null,
);

const editingPresetModelSelect = computed({
    get: () => {
        const m = editingPreset.value?.defaults.model ?? "";
        return presetModelValues.has(m) ? m : "__custom__";
    },
    set: (v: string) => {
        if (!editingPreset.value) return;
        const targetId = editingPreset.value.id;
        props.store.updatePresetMeta(targetId, (p) => ({
            ...p,
            defaults: {
                ...p.defaults,
                model: v !== "__custom__" ? v : (presetModelValues.has(p.defaults.model) ? "" : p.defaults.model),
            },
        }));
    },
});

function patchEditingPreset(patcher: (p: PresetProfile) => PresetProfile) {
    if (!editingPreset.value) return;
    props.store.updatePresetMeta(editingPreset.value.id, patcher);
}

async function handleTab2CreatePreset(cloneCurrent: boolean) {
    const baseName = tab2NewPresetName.value.trim() || ("预设方案 " + String(props.store.presets.value.length + 1));
    if (cloneCurrent && editingPreset.value) {
        props.store.selectPreset(editingPreset.value.id);
    }
    const ok = await props.store.createPreset(baseName, false);
    if (ok) {
        editingPresetId.value = props.store.activePresetId.value;
        tab2NewPresetName.value = "";
        showTab2NewPreset.value = false;
    }
}

function requestDeletePreset() {
    if (!editingPreset.value || props.store.presets.value.length <= 1) return;
    const target = editingPreset.value;
    askDangerConfirm(
        "删除配置预设",
        `确定删除预设方案「${target.name}」吗？该方案的画师串、负面词和采样参数将被移除。`,
        "删除预设",
        () => props.store.deletePreset(target.id),
    );
}

// =========================================================================
// 多角色站位可视化舞台与 5×5 宫格 + 精确坐标控制（按 uid 稳定索引）
// =========================================================================
const charPickerId = ref("");
const showAdvanced = ref(false);
const showPromptPreview = ref(false);
const activeCharIndex = ref<number>(0);
const expandedPosUids = ref<Record<string, boolean>>({});
const stageEl = ref<HTMLElement | null>(null);
const draggingIdx = ref<number | null>(null);

const CHAR_COLORS = ["#3b82f6", "#ec4899", "#f59e0b", "#10b981", "#8b5cf6", "#06b6d4"];
const GRID_COLS = ["A", "B", "C", "D", "E"] as const;
const GRID_ROWS = [1, 2, 3, 4, 5] as const;

function colorForIndex(idx: number): string {
    return CHAR_COLORS[idx % CHAR_COLORS.length]!;
}

watch(
    () => props.store.selectedCharacters.value.length,
    (len) => {
        if (len === 0) activeCharIndex.value = 0;
        else if (activeCharIndex.value >= len) activeCharIndex.value = len - 1;
    },
);

const stageBoxStyle = computed(() => {
    const {width, height} = props.store.resolvedSize.value;
    const ratio = width / height;
    const maxW = 240;
    const maxH = 220;
    let w = maxW;
    let h = w / ratio;
    if (h > maxH) {
        h = maxH;
        w = h * ratio;
    }
    return {
        width: `${String(Math.round(w))}px`,
        height: `${String(Math.round(h))}px`,
    };
});

const hasAnyExplicitCoords = computed(() =>
    props.store.selectedCharacters.value.some((s) => s.center !== null && s.center !== undefined),
);

function formatCoord(n: number): string {
    return n.toFixed(2);
}

function gridCodeFromCenter(center: CharCenter | null | undefined): string | null {
    if (!center) return null;
    for (let r = 0; r < 5; r += 1) {
        for (let c = 0; c < 5; c += 1) {
            const gx = Math.round((0.1 + c * 0.2) * 100) / 100;
            const gy = Math.round((0.1 + r * 0.2) * 100) / 100;
            if (Math.abs(center.x - gx) < 0.011 && Math.abs(center.y - gy) < 0.011) {
                return GRID_COLS[c]! + String(GRID_ROWS[r]!);
            }
        }
    }
    return null;
}

function setGridCell(charIdx: number, colIdx: number, rowIdx: number) {
    const x = Math.round((0.1 + colIdx * 0.2) * 100) / 100;
    const y = Math.round((0.1 + rowIdx * 0.2) * 100) / 100;
    activeCharIndex.value = charIdx;
    props.store.setCharacterCenter(charIdx, {x, y});
}

function isGridCellSelected(center: CharCenter | null | undefined, colIdx: number, rowIdx: number): boolean {
    if (!center) return false;
    const gx = Math.round((0.1 + colIdx * 0.2) * 100) / 100;
    const gy = Math.round((0.1 + rowIdx * 0.2) * 100) / 100;
    return Math.abs(center.x - gx) < 0.011 && Math.abs(center.y - gy) < 0.011;
}

function positionSummary(center: CharCenter | null | undefined): string {
    if (!center) return "自动站位";
    const grid = gridCodeFromCenter(center);
    const coords = `${formatCoord(center.x)}, ${formatCoord(center.y)}`;
    return grid ? `${grid} (${coords})` : `(${coords})`;
}

function togglePositionMode(idx: number, uid: string) {
    activeCharIndex.value = idx;
    const cur = props.store.selectedCharacters.value[idx]?.center;
    if (cur) {
        props.store.setCharacterCenter(idx, null);
    } else {
        const total = props.store.selectedCharacters.value.length;
        const defaultX = total <= 1 ? 0.5 : Math.round((0.25 + (idx / Math.max(1, total - 1)) * 0.5) * 100) / 100;
        props.store.setCharacterCenter(idx, {x: defaultX, y: 0.5});
        expandedPosUids.value = {...expandedPosUids.value, [uid]: true};
    }
}

function togglePositionPanel(idx: number, uid: string) {
    activeCharIndex.value = idx;
    expandedPosUids.value = {
        ...expandedPosUids.value,
        [uid]: !expandedPosUids.value[uid],
    };
}

function removeSlot(uid: string) {
    if (expandedPosUids.value[uid]) {
        const next = {...expandedPosUids.value};
        delete next[uid];
        expandedPosUids.value = next;
    }
    props.store.removeCharacterFromScene(uid);
}

function updateAxisCoord(idx: number, axis: "x" | "y", rawVal: number | string) {
    const num = Number(rawVal);
    if (!Number.isFinite(num)) return;
    const clamped = Math.min(1, Math.max(0, Math.round(num * 100) / 100));
    const cur = props.store.selectedCharacters.value[idx]?.center ?? {x: 0.5, y: 0.5};
    props.store.setCharacterCenter(idx, {
        x: axis === "x" ? clamped : cur.x,
        y: axis === "y" ? clamped : cur.y,
    });
}

function updateStageFromPointer(e: PointerEvent, charIdx: number) {
    const el = stageEl.value;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = Math.min(1, Math.max(0, Math.round(((e.clientX - rect.left) / rect.width) * 100) / 100));
    const ny = Math.min(1, Math.max(0, Math.round(((e.clientY - rect.top) / rect.height) * 100) / 100));
    props.store.setCharacterCenter(charIdx, {x: nx, y: ny});
}

function onStagePointerDown(e: PointerEvent) {
    if (props.store.selectedCharacters.value.length === 0) return;
    const idx = Math.min(activeCharIndex.value, props.store.selectedCharacters.value.length - 1);
    activeCharIndex.value = idx;
    draggingIdx.value = idx;
    (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId);
    updateStageFromPointer(e, idx);
}

function onPinPointerDown(e: PointerEvent, idx: number) {
    e.stopPropagation();
    activeCharIndex.value = idx;
    draggingIdx.value = idx;
    stageEl.value?.setPointerCapture?.(e.pointerId);
    if (!props.store.selectedCharacters.value[idx]?.center) {
        updateStageFromPointer(e, idx);
    }
}

function onStagePointerMove(e: PointerEvent) {
    if (draggingIdx.value === null) return;
    updateStageFromPointer(e, draggingIdx.value);
}

function onStagePointerUp(e: PointerEvent) {
    if (draggingIdx.value === null) return;
    draggingIdx.value = null;
    (e.currentTarget as HTMLElement | null)?.releasePointerCapture?.(e.pointerId);
}

const characterSearchOptions = computed(() =>
    props.store.bundle.value.characters.map((c) => ({
        value: c.id,
        label: c.cnName + (c.enName ? " (" + c.enName + ")" : ""),
        description: c.id,
    })),
);

const targetFileOptions = computed(() =>
    props.store.projectFiles.value.map((f) => ({
        value: f,
        label: f,
    })),
);

function getCharacterById(id: string): CharacterPreset | undefined {
    return props.store.bundle.value.characters.find((c) => c.id === id);
}

function outfitOptionsFor(charId: string) {
    const ch = getCharacterById(charId);
    const list = [{value: "__none__", label: "仅角色核心特征（不叠服装）"}];
    if (ch) {
        ch.outfits.forEach((o, idx) => {
            list.push({value: String(idx), label: o.name || "服装 #" + String(idx + 1)});
        });
    }
    return list;
}

function addPickedCharacter() {
    if (!charPickerId.value) return;
    const idx = props.store.addCharacterToScene(charPickerId.value);
    if (idx >= 0) activeCharIndex.value = idx;
    charPickerId.value = "";
}

function addCustomCharacterSlot() {
    const idx = props.store.addCharacterToScene("__custom__");
    if (idx >= 0) activeCharIndex.value = idx;
}

const showApiKey = ref(false);
const editingCharId = ref("");
const jsonIoText = ref("");
const showJsonBox = ref(false);
const exportIncludeApiKey = ref(false);

watch(
    () => props.store.bundle.value.characters,
    (chars) => {
        if (chars.length === 0) {
            editingCharId.value = "";
        } else if (!chars.some((c) => c.id === editingCharId.value)) {
            editingCharId.value = chars[0]!.id;
        }
    },
    {immediate: true},
);

const editingChar = computed(() =>
    props.store.bundle.value.characters.find((c) => c.id === editingCharId.value) ?? null,
);

function createNewCharacter() {
    const idx = props.store.bundle.value.characters.length + 1;
    const id = "char-" + String(Date.now()).slice(-6);
    const fresh: CharacterPreset = {
        id,
        cnName: "新角色 " + String(idx),
        enName: "New Character",
        traits: "1girl, ",
        negativePrompt: "",
        outfits: [],
    };
    props.store.bundle.value.characters.push(fresh);
    editingCharId.value = id;
}

function requestDeleteEditingCharacter() {
    if (!editingChar.value) return;
    const target = editingChar.value;
    askDangerConfirm(
        "删除角色预设",
        `确定删除角色「${target.cnName}」（${target.id}）及其全部 ${String(target.outfits.length)} 套服装吗？（点击保存后生效）`,
        "删除角色",
        () => {
            props.store.bundle.value.characters = props.store.bundle.value.characters.filter((c) => c.id !== target.id);
        },
    );
}

function addOutfitToEditing() {
    if (!editingChar.value) return;
    editingChar.value.outfits.push({
        name: "新服装",
        tags: "",
    });
}

function removeOutfitFromEditing(idx: number) {
    if (!editingChar.value) return;
    editingChar.value.outfits.splice(idx, 1);
}

function handleExportJson() {
    jsonIoText.value = props.store.exportJsonString(exportIncludeApiKey.value);
    showJsonBox.value = true;
}

function handleImportJson() {
    if (!jsonIoText.value.trim()) return;
    if (props.store.importJsonString(jsonIoText.value)) {
        showJsonBox.value = false;
    }
}

function requestResetPresets() {
    askDangerConfirm(
        "重置内置默认预设与角色",
        "将用内置预设覆盖默认方案与内置角色库（保留当前 API Key 与你新建的自定义预设方案）。确定继续吗？",
        "确认重置",
        () => props.store.resetPresets(),
    );
}

function requestClearHistory() {
    askDangerConfirm(
        "清空全部历史记录",
        `将清空全部 ${String(props.store.history.value.length)} 条生图记录及对应的临时图片缓存（不会删除已保存到作品 插图/ 的文件）。`,
        "清空历史",
        () => props.store.clearAllHistory(),
    );
}

function historyParamsSummary(item: HistoryEntry): string {
    const parts: string[] = [];
    if (item.steps !== undefined) parts.push(`steps ${String(item.steps)}`);
    if (item.scale !== undefined) parts.push(`CFG ${String(item.scale)}`);
    if (item.varietyPlus) parts.push("Variety+");
    if (item.selectedCharacters && item.selectedCharacters.length > 0) {
        parts.push(`${String(item.selectedCharacters.length)} 角色`);
    }
    return parts.join(" · ");
}

function openHistoryLightbox(item: HistoryEntry) {
    const url = props.store.historyThumbUrls.value[item.id];
    if (!url) return;
    openLightbox({
        src: url,
        alt: item.scenePrompt || `Seed ${String(item.seed)}`,
        downloadName: item.savedFileName || `nai-${String(item.seed)}.png`,
        copyText: item.finalPositive,
    });
}
</script>

<template>
    <div class="nai-panel">
        <Tabs v-model="activeTab" :items="tabItems" size="sm" overflow="adapt" />

        <div v-if="props.store.externalUpdateNotice.value" class="nai-notice">
            <span>{{ props.store.externalUpdateNotice.value }}</span>
            <Button size="sm" variant="secondary" icon-class="i-lucide-refresh-cw" @click="props.store.reloadFromServer()">
                重新载入最新数据
            </Button>
        </div>

        <p v-if="props.store.errorMessage.value" class="nai-alert nai-alert--danger" role="alert">
            {{ props.store.errorMessage.value }}
        </p>
        <p v-if="props.store.statusMessage.value" class="nai-alert nai-alert--info" aria-live="polite">
            {{ props.store.statusMessage.value }}
        </p>

        <!-- TAB 1: GENERATE -->
        <div v-if="activeTab === 'generate'" class="nai-section">
            <div v-if="!props.store.bundle.value.api.apiKey.trim()" class="nai-notice">
                <span>尚未填写 NovelAI 密钥</span>
                <Button size="sm" variant="secondary" @click="activeTab = 'presets'">去填写密钥与配置</Button>
            </div>

            <!-- 多套预设快速切换栏 -->
            <div class="nai-card">
                <div class="nai-card__head">
                    <span class="nai-card__title">当前配置预设</span>
                    <Badge tone="neutral" size="sm">{{ props.store.presets.value.length }} 套</Badge>
                </div>
                <div class="nai-row-grow">
                    <Select
                        :model-value="props.store.activePresetId.value"
                        :options="presetSelectOptions"
                        size="sm"
                        @update:model-value="(v) => props.store.selectPreset(v)"
                    />
                    <IconButton
                        icon-class="i-lucide-save"
                        aria-label="更新当前预设"
                        title="把当前模型、画幅、采样参数与提示词更新到所选预设"
                        size="sm"
                        @click="props.store.saveCurrentToActivePreset()"
                    />
                    <IconButton
                        icon-class="i-lucide-bookmark-plus"
                        aria-label="另存为新预设"
                        title="将当前全套参数另存为新预设"
                        size="sm"
                        @click="showNewPresetBox = !showNewPresetBox"
                    />
                </div>
                <div v-if="showNewPresetBox" class="nai-row-grow">
                    <Input v-model="newPresetName" placeholder="新预设名称（如：V5 竖版厚涂）" size="sm" />
                    <Button size="sm" variant="primary" :disabled="!newPresetName.trim()" @click="handleQuickSaveAsPreset">
                        保存
                    </Button>
                </div>
            </div>

            <Field label="画幅尺寸">
                <div class="nai-row-grow">
                    <Select v-model="props.store.sizePreset.value" :options="sizeOptions" size="sm" />
                    <IconButton
                        icon-class="i-lucide-arrow-left-right"
                        aria-label="互换宽高"
                        title="互换横竖宽高比"
                        size="sm"
                        @click="props.store.swapDimensions()"
                    />
                </div>
            </Field>

            <div v-if="props.store.sizePreset.value === 'custom'" class="nai-row-2">
                <Field label="宽（64 倍数）">
                    <NumberInput v-model="props.store.customWidth.value" min="64" max="2048" step="64" size="sm" />
                </Field>
                <Field label="高（64 倍数）">
                    <NumberInput v-model="props.store.customHeight.value" min="64" max="2048" step="64" size="sm" />
                </Field>
            </div>

            <div class="nai-row-2">
                <Field label="模型">
                    <Select v-model="genModelSelect" :options="modelOptions" size="sm" />
                </Field>
                <Field label="抽卡张数">
                    <Select v-model="props.store.batchCount.value" :options="batchCountOptions" size="sm" />
                </Field>
            </div>
            <Field v-if="genModelSelect === '__custom__'" label="自定义模型 ID">
                <Input v-model="props.store.model.value" placeholder="例如 nai-diffusion-5-full" size="sm" />
            </Field>

            <div class="nai-card">
                <div class="nai-card__head">
                    <span class="nai-card__title">多角色预设与精确站位</span>
                    <Badge tone="neutral" size="sm">{{ props.store.selectedCharacters.value.length }}</Badge>
                </div>
                <div class="nai-row-grow">
                    <SearchSelect
                        v-model="charPickerId"
                        :options="characterSearchOptions"
                        placeholder="搜索角色名添加…"
                        empty-text="无匹配角色"
                        size="sm"
                    />
                    <Button size="sm" variant="secondary" icon-class="i-lucide-plus" :disabled="!charPickerId" @click="addPickedCharacter">
                        添加
                    </Button>
                    <Button size="sm" variant="subtle" title="添加空白角色槽位" @click="addCustomCharacterSlot">
                        +空槽
                    </Button>
                </div>

                <!-- 交互式 2D 多角色站位舞台预览 -->
                <div
                    v-if="props.store.selectedCharacters.value.length > 0 && props.store.useCharacterPrompts.value"
                    class="nai-stage-wrap"
                >
                    <div class="nai-stage-head">
                        <span class="nai-muted-label">
                            站位舞台（点击或拖拽定位 #{{ activeCharIndex + 1 }}）
                        </span>
                        <Badge :tone="hasAnyExplicitCoords ? 'accent' : 'neutral'" size="sm">
                            {{ hasAnyExplicitCoords ? "精确坐标" : "AI 自动" }}
                        </Badge>
                    </div>
                    <div
                        ref="stageEl"
                        class="nai-stage"
                        :style="stageBoxStyle"
                        @pointerdown="onStagePointerDown"
                        @pointermove="onStagePointerMove"
                        @pointerup="onStagePointerUp"
                        @pointercancel="onStagePointerUp"
                    >
                        <div class="nai-stage-grid">
                            <div v-for="n in 25" :key="n" class="nai-stage-cell" />
                        </div>
                        <span class="nai-stage-size-tag">
                            {{ props.store.resolvedSize.value.width }}×{{ props.store.resolvedSize.value.height }}
                        </span>
                        <button
                            v-for="(sel, idx) in props.store.selectedCharacters.value"
                            :key="'pin-' + sel.uid"
                            type="button"
                            class="nai-stage-pin"
                            :class="{
                                'is-active': idx === activeCharIndex,
                                'is-auto': !sel.center,
                            }"
                            :style="{
                                left: `${String((sel.center?.x ?? 0.5) * 100)}%`,
                                top: `${String((sel.center?.y ?? 0.5) * 100)}%`,
                                '--pin-color': colorForIndex(idx),
                            }"
                            :title="`#${String(idx + 1)} ${sel.id === '__custom__' ? '自定义' : (getCharacterById(sel.id)?.cnName ?? sel.id)} (${formatCoord(sel.center?.x ?? 0.5)}, ${formatCoord(sel.center?.y ?? 0.5)})`"
                            @pointerdown="onPinPointerDown($event, idx)"
                        >
                            <span>{{ idx + 1 }}</span>
                        </button>
                    </div>
                    <p v-if="hasAnyExplicitCoords && props.store.selectedCharacters.value.some((s) => !s.center)" class="nai-muted-label">
                        注：已开启精确坐标，未指定位置的角色将默认位于中心 (0.50, 0.50)。
                    </p>
                </div>

                <div
                    v-for="(sel, idx) in props.store.selectedCharacters.value"
                    :key="sel.uid"
                    class="nai-char-chip"
                    :class="{'is-selected': idx === activeCharIndex}"
                    @click="activeCharIndex = idx"
                >
                    <div class="nai-char-chip__top">
                        <div class="nai-char-name">
                            <span class="nai-char-dot" :style="{background: colorForIndex(idx)}">{{ idx + 1 }}</span>
                            <strong>{{ sel.id === '__custom__' ? '自定义角色 #' + String(idx + 1) : (getCharacterById(sel.id)?.cnName ?? sel.id) }}</strong>
                        </div>
                        <div class="nai-char-actions">
                            <button
                                type="button"
                                class="nai-pos-badge"
                                :class="{'is-manual': Boolean(sel.center)}"
                                title="展开/收起精确站位棋盘与 XY 微调"
                                @click.stop="togglePositionPanel(idx, sel.uid)"
                            >
                                {{ positionSummary(sel.center) }}
                            </button>
                            <IconButton
                                icon-class="i-lucide-trash-2"
                                aria-label="移除角色"
                                title="移除角色"
                                size="sm"
                                @click.stop="removeSlot(sel.uid)"
                            />
                        </div>
                    </div>

                    <Select
                        v-if="sel.id !== '__custom__'"
                        :model-value="sel.outfitIndex === null ? '__none__' : String(sel.outfitIndex)"
                        :options="outfitOptionsFor(sel.id)"
                        size="sm"
                        @update:model-value="(v) => { sel.outfitIndex = v === '__none__' ? null : Number(v); }"
                    />

                    <!-- 精确站位控制面板 -->
                    <div v-if="expandedPosUids[sel.uid]" class="nai-pos-editor" @click.stop>
                        <div class="nai-pos-editor__bar">
                            <span class="nai-muted-label">坐标控制</span>
                            <Button
                                size="sm"
                                :variant="sel.center ? 'secondary' : 'subtle'"
                                @click="togglePositionMode(idx, sel.uid)"
                            >
                                {{ sel.center ? "切回自动站位" : "启用精确坐标" }}
                            </Button>
                        </div>

                        <div class="nai-grid-5x5">
                            <template v-for="(rowNum, rIdx) in GRID_ROWS" :key="rowNum">
                                <button
                                    v-for="(colChar, cIdx) in GRID_COLS"
                                    :key="colChar + String(rowNum)"
                                    type="button"
                                    class="nai-grid-btn"
                                    :class="{'is-hit': isGridCellSelected(sel.center, cIdx, rIdx)}"
                                    :title="`${colChar}${String(rowNum)} (${(0.1 + cIdx * 0.2).toFixed(1)}, ${(0.1 + rIdx * 0.2).toFixed(1)})`"
                                    @click="setGridCell(idx, cIdx, rIdx)"
                                >
                                    {{ colChar }}{{ rowNum }}
                                </button>
                            </template>
                        </div>

                        <div class="nai-axis-row">
                            <span class="nai-axis-label">X 横</span>
                            <input
                                class="nai-range"
                                type="range"
                                min="0"
                                max="1"
                                step="0.01"
                                :value="sel.center?.x ?? 0.5"
                                @input="updateAxisCoord(idx, 'x', ($event.target as HTMLInputElement).value)"
                            />
                            <input
                                class="nai-num-mini"
                                type="number"
                                min="0"
                                max="1"
                                step="0.01"
                                :value="formatCoord(sel.center?.x ?? 0.5)"
                                @change="updateAxisCoord(idx, 'x', ($event.target as HTMLInputElement).value)"
                            />
                        </div>
                        <div class="nai-axis-row">
                            <span class="nai-axis-label">Y 纵</span>
                            <input
                                class="nai-range"
                                type="range"
                                min="0"
                                max="1"
                                step="0.01"
                                :value="sel.center?.y ?? 0.5"
                                @input="updateAxisCoord(idx, 'y', ($event.target as HTMLInputElement).value)"
                            />
                            <input
                                class="nai-num-mini"
                                type="number"
                                min="0"
                                max="1"
                                step="0.01"
                                :value="formatCoord(sel.center?.y ?? 0.5)"
                                @change="updateAxisCoord(idx, 'y', ($event.target as HTMLInputElement).value)"
                            />
                        </div>
                    </div>

                    <TagPromptEditor
                        v-model="sel.prompt"
                        :store="props.store"
                        placeholder="该角色独立动作 / 神态 / 临时服装（支持 source#/target# 与中文核验）…"
                        :rows="2"
                    />
                    <TagPromptEditor
                        v-model="sel.negative"
                        :store="props.store"
                        placeholder="该角色独立负面词（可选）"
                        :rows="1"
                    />
                </div>
            </div>

            <Field label="场景与动作提示词 (Prompt)">
                <TagPromptEditor
                    v-model="props.store.scenePrompt.value"
                    :store="props.store"
                    placeholder="输入英文 Tag、首字母缩写（如 lb / wg）或中文反查…"
                    :rows="4"
                />
            </Field>

            <Field label="局部追加负面词 (Negative)">
                <TagPromptEditor
                    v-model="props.store.sceneNegative.value"
                    :store="props.store"
                    placeholder="仅针对本图额外排除的词…"
                    :rows="2"
                />
            </Field>

            <div class="nai-switches">
                <div class="nai-switch-row">
                    <span>拼入全局画师串</span>
                    <Switch v-model="props.store.useArtistPrefix.value" size="sm" />
                </div>
                <div class="nai-switch-row">
                    <span>拼入全局负面词</span>
                    <Switch v-model="props.store.useGlobalNegative.value" size="sm" />
                </div>
                <div class="nai-switch-row">
                    <span>Variety+（V4.5/V5 构图与光影增强）</span>
                    <Switch v-model="props.store.varietyPlus.value" size="sm" />
                </div>
                <div class="nai-switch-row">
                    <span>V4/V5 多角色独立槽位（char_captions 防串色）</span>
                    <Switch v-model="props.store.useCharacterPrompts.value" size="sm" />
                </div>
                <div class="nai-switch-row">
                    <span>单张生图后自动存入当前作品 插图/</span>
                    <Switch v-model="props.store.autoSaveToProject.value" size="sm" />
                </div>
            </div>

            <div class="nai-toggles">
                <Button size="sm" variant="subtle" @click="showAdvanced = !showAdvanced">
                    {{ showAdvanced ? "收起采样参数" : "展开采样参数" }}
                </Button>
                <Button size="sm" variant="subtle" @click="showPromptPreview = !showPromptPreview">
                    {{ showPromptPreview ? "收起完整 Prompt" : "预览完整 Prompt" }}
                </Button>
            </div>

            <div v-if="showAdvanced" class="nai-card">
                <div class="nai-row-2">
                    <Field label="Steps">
                        <NumberInput v-model="props.store.steps.value" min="1" max="50" step="1" size="sm" />
                    </Field>
                    <Field label="CFG Scale">
                        <NumberInput v-model="props.store.scale.value" min="0" max="20" step="0.5" size="sm" />
                    </Field>
                </div>
                <Field label="Sampler">
                    <Select v-model="props.store.sampler.value" :options="samplerOptions" size="sm" />
                </Field>
                <Field label="Noise Schedule">
                    <Select v-model="props.store.noiseSchedule.value" :options="noiseOptions" size="sm" />
                </Field>
                <Field label="NovelAI 内置负面档 (UC Preset)">
                    <Select v-model="props.store.ucPreset.value" :options="ucPresetOptions" size="sm" />
                </Field>
                <div class="nai-row-2">
                    <Field label="CFG Rescale">
                        <NumberInput v-model="props.store.cfgRescale.value" min="0" max="1" step="0.05" size="sm" />
                    </Field>
                    <Field label="Seed（留空随机）">
                        <Input v-model="props.store.seedInput.value" placeholder="随机" size="sm" />
                    </Field>
                </div>
                <Field label="文件名前缀">
                    <Input v-model="props.store.filePrefix.value" placeholder="nai" size="sm" />
                </Field>
                <div class="nai-switch-row">
                    <span>NovelAI Quality Toggle</span>
                    <Switch v-model="props.store.qualityToggle.value" size="sm" />
                </div>
            </div>

            <div v-if="showPromptPreview" class="nai-card">
                <span class="nai-muted-label">全局 Base Positive（{{ props.store.previewPrompts.value.finalPositive.length }} 字符）</span>
                <pre class="nai-pre">{{ props.store.previewPrompts.value.finalPositive }}</pre>
                <template v-for="(cc, cIdx) in props.store.previewPrompts.value.charCaptions" :key="cc.id + '-' + String(cIdx)">
                    <span class="nai-muted-label">
                        角色槽位 #{{ cIdx + 1 }}：{{ cc.label }}（{{ cc.hasExplicitCenter ? `${formatCoord(cc.center.x)}, ${formatCoord(cc.center.y)}` : "自动站位" }}）
                    </span>
                    <pre class="nai-pre">{{ cc.charCaption }}</pre>
                    <pre v-if="cc.negativeCaption" class="nai-pre">UC: {{ cc.negativeCaption }}</pre>
                </template>
                <span class="nai-muted-label">全局 Base Negative（{{ props.store.previewPrompts.value.finalNegative.length }} 字符）</span>
                <pre class="nai-pre">{{ props.store.previewPrompts.value.finalNegative }}</pre>
            </div>

            <div class="nai-row-grow">
                <Button
                    variant="primary"
                    block
                    icon-class="i-lucide-sparkles"
                    :loading="props.store.busy.value"
                    :disabled="props.store.busy.value"
                    @click="props.store.generateImage()"
                >
                    {{ props.store.busy.value
                        ? (props.store.batchProgress.value || "正在向 NovelAI 生成…")
                        : (Number(props.store.batchCount.value) > 1 ? `批量生成 ${props.store.batchCount.value} 张` : "生成图片") }}
                </Button>
                <Button
                    v-if="props.store.busy.value"
                    variant="danger"
                    size="sm"
                    icon-class="i-lucide-x"
                    @click="props.store.cancelGeneration()"
                >
                    取消
                </Button>
            </div>

            <div v-if="props.store.lastResult.value" class="nai-card">
                <div class="nai-card__head">
                    <div class="nai-row-inline">
                        <Badge tone="success" size="sm">Seed {{ props.store.lastResult.value.seed }}</Badge>
                        <Badge tone="neutral" size="sm">{{ props.store.lastResult.value.width }}×{{ props.store.lastResult.value.height }}</Badge>
                    </div>
                    <IconButton
                        icon-class="i-lucide-maximize-2"
                        aria-label="放大查看大图"
                        title="放大查看大图"
                        size="sm"
                        @click="openLightbox({
                            src: props.store.lastResult.value!.previewUrl,
                            alt: props.store.insertAlt.value,
                            downloadName: props.store.lastResult.value!.savedFileName || props.store.lastResult.value!.suggestedFileName,
                            copyText: props.store.lastResult.value!.finalPositive,
                        })"
                    />
                </div>

                <!-- 批量抽卡缩略条 -->
                <div v-if="props.store.batchResults.value.length > 1" class="nai-batch-strip">
                    <button
                        v-for="(br, bIdx) in props.store.batchResults.value"
                        :key="br.historyId"
                        type="button"
                        class="nai-batch-thumb"
                        :class="{'is-active': bIdx === props.store.activeResultIndex.value}"
                        :title="`第 ${String(bIdx + 1)} 张 · Seed ${String(br.seed)}`"
                        @click="props.store.activeResultIndex.value = bIdx"
                    >
                        <img :src="br.previewUrl" :alt="'#' + String(bIdx + 1)" />
                        <span class="nai-batch-num">{{ bIdx + 1 }}{{ br.savedFileName ? "✓" : "" }}</span>
                    </button>
                </div>

                <button
                    type="button"
                    class="nai-preview-btn"
                    title="点击放大查看原图"
                    @click="openLightbox({
                        src: props.store.lastResult.value!.previewUrl,
                        alt: props.store.insertAlt.value,
                        downloadName: props.store.lastResult.value!.savedFileName || props.store.lastResult.value!.suggestedFileName,
                        copyText: props.store.lastResult.value!.finalPositive,
                    })"
                >
                    <img
                        class="nai-preview-img"
                        :src="props.store.lastResult.value.previewUrl"
                        :alt="props.store.insertAlt.value"
                    />
                </button>

                <div v-if="!props.store.lastResult.value.savedFileName" class="nai-row-grow">
                    <Button size="sm" variant="secondary" icon-class="i-lucide-save" block @click="props.store.saveLastResultManually()">
                        保存到当前作品 插图/
                    </Button>
                </div>
                <template v-else>
                    <p class="nai-muted-label">已存为：插图/{{ props.store.lastResult.value.savedFileName }}</p>
                    <Field label="插图说明 (Alt)">
                        <Input v-model="props.store.insertAlt.value" size="sm" />
                    </Field>
                    <Field label="目标 Markdown 文件">
                        <div class="nai-row-grow">
                            <SearchSelect
                                v-model="props.store.targetMdPath.value"
                                :options="targetFileOptions"
                                placeholder="选择章节或设定文件…"
                                empty-text="未找到 .md 文件"
                                size="sm"
                            />
                            <IconButton
                                icon-class="i-lucide-refresh-cw"
                                aria-label="刷新文件列表"
                                title="刷新文件列表"
                                size="sm"
                                @click="props.store.refreshProjectFiles()"
                            />
                        </div>
                    </Field>
                    <Field label="插入位置">
                        <Select v-model="props.store.insertPosition.value" :options="insertPositionOptions" size="sm" />
                    </Field>
                    <div class="nai-row-2">
                        <CopyButton :text="props.store.markdownSnippet.value" label="复制引用" />
                        <Button
                            size="sm"
                            variant="secondary"
                            icon-class="i-lucide-image-plus"
                            :disabled="!props.store.targetMdPath.value"
                            @click="props.store.appendLastResultToMarkdown()"
                        >
                            插入到文件
                        </Button>
                    </div>
                </template>
            </div>
        </div>

        <!-- TAB 2: PRESETS & API CONFIG -->
        <div v-else-if="activeTab === 'presets'" class="nai-section">
            <div class="nai-sticky-bar">
                <Button
                    variant="primary"
                    size="sm"
                    icon-class="i-lucide-save"
                    :loading="props.store.saving.value"
                    block
                    @click="props.store.saveConfig(false)"
                >
                    {{ props.store.dirty.value ? "保存配置与全部预设 *" : "已保存（点击再次保存）" }}
                </Button>
            </div>

            <div class="nai-card">
                <span class="nai-card__title">NovelAI 调用接口与密钥（全局共用）</span>
                <Field label="调用地址 (Endpoint URL)" description="填域名（如 https://your-proxy.example.com）会自动补 /ai/generate-image；若中转路径不同请填完整 URL">
                    <Input v-model="props.store.bundle.value.api.endpoint" placeholder="https://image.novelai.net/ai/generate-image" size="sm" />
                </Field>
                <Field label="密钥 (API Key / Token)">
                    <div class="nai-row-grow">
                        <Input
                            v-model="props.store.bundle.value.api.apiKey"
                            :type="showApiKey ? 'text' : 'password'"
                            placeholder="pst-..."
                            size="sm"
                        />
                        <IconButton
                            :icon-class="showApiKey ? 'i-lucide-eye-off' : 'i-lucide-eye'"
                            :aria-label="showApiKey ? '隐藏密钥' : '显示密钥'"
                            :title="showApiKey ? '隐藏密钥' : '显示密钥'"
                            size="sm"
                            @click="showApiKey = !showApiKey"
                        />
                    </div>
                </Field>
                <Button
                    size="sm"
                    variant="secondary"
                    icon-class="i-lucide-wifi"
                    :loading="props.store.testingConnection.value"
                    :disabled="props.store.testingConnection.value"
                    block
                    @click="props.store.testApiConnection()"
                >
                    {{ props.store.testingConnection.value ? "正在测试连通性…" : "测试连接 / 查询 Anlas 余额" }}
                </Button>
                <p
                    v-if="props.store.connectionResult.value"
                    class="nai-muted-label"
                    :class="props.store.connectionResult.value.connected ? 'nai-text-ok' : 'nai-text-err'"
                >
                    {{ props.store.connectionResult.value.message }}
                </p>
            </div>

            <!-- 多套预设方案管理 -->
            <div class="nai-card">
                <div class="nai-card__head">
                    <span class="nai-card__title">多套配置预设 ({{ props.store.presets.value.length }})</span>
                    <Button size="sm" variant="secondary" icon-class="i-lucide-plus" @click="showTab2NewPreset = !showTab2NewPreset">
                        新建方案
                    </Button>
                </div>

                <div v-if="showTab2NewPreset" class="nai-char-chip">
                    <Input v-model="tab2NewPresetName" placeholder="输入新预设名称…" size="sm" />
                    <div class="nai-row-2">
                        <Button size="sm" variant="secondary" @click="handleTab2CreatePreset(true)">复制当前方案</Button>
                        <Button size="sm" variant="primary" @click="handleTab2CreatePreset(false)">基于默认新建</Button>
                    </div>
                </div>

                <div class="nai-row-grow">
                    <Select v-model="editingPresetId" :options="presetSelectOptions" size="sm" />
                    <Button
                        size="sm"
                        variant="secondary"
                        :disabled="!editingPreset || editingPreset.id === props.store.activePresetId.value"
                        @click="editingPreset && props.store.selectPreset(editingPreset.id)"
                    >
                        {{ editingPreset?.id === props.store.activePresetId.value ? "当前激活" : "激活使用" }}
                    </Button>
                    <IconButton
                        icon-class="i-lucide-trash-2"
                        aria-label="删除此预设"
                        title="删除此预设"
                        size="sm"
                        :disabled="!editingPreset || props.store.presets.value.length <= 1"
                        @click="requestDeletePreset"
                    />
                </div>

                <template v-if="editingPreset">
                    <Field label="预设方案名称">
                        <Input
                            :model-value="editingPreset.name"
                            size="sm"
                            @update:model-value="(v) => patchEditingPreset((p) => ({...p, name: v}))"
                        />
                    </Field>
                    <Field label="默认模型">
                        <Select v-model="editingPresetModelSelect" :options="modelOptions" size="sm" />
                    </Field>
                    <Field v-if="editingPresetModelSelect === '__custom__'" label="自定义模型 ID">
                        <Input
                            :model-value="editingPreset.defaults.model"
                            placeholder="例如 nai-diffusion-5-full"
                            size="sm"
                            @update:model-value="(v) => patchEditingPreset((p) => ({...p, defaults: {...p.defaults, model: v}}))"
                        />
                    </Field>
                    <Field label="默认画幅">
                        <Select
                            :model-value="editingPreset.defaults.sizePreset"
                            :options="sizeOptions"
                            size="sm"
                            @update:model-value="(v) => patchEditingPreset((p) => ({...p, defaults: {...p.defaults, sizePreset: v}}))"
                        />
                    </Field>
                    <div v-if="editingPreset.defaults.sizePreset === 'custom'" class="nai-row-2">
                        <Field label="默认宽">
                            <NumberInput
                                :model-value="String(editingPreset.defaults.customWidth ?? 832)"
                                min="64"
                                max="2048"
                                step="64"
                                size="sm"
                                @update:model-value="(v) => patchEditingPreset((p) => ({...p, defaults: {...p.defaults, customWidth: snapDimension64(v, 832)}}))"
                            />
                        </Field>
                        <Field label="默认高">
                            <NumberInput
                                :model-value="String(editingPreset.defaults.customHeight ?? 1216)"
                                min="64"
                                max="2048"
                                step="64"
                                size="sm"
                                @update:model-value="(v) => patchEditingPreset((p) => ({...p, defaults: {...p.defaults, customHeight: snapDimension64(v, 1216)}}))"
                            />
                        </Field>
                    </div>
                    <div class="nai-row-2">
                        <Field label="Steps">
                            <NumberInput
                                :model-value="String(editingPreset.defaults.steps)"
                                min="1"
                                max="50"
                                step="1"
                                size="sm"
                                @update:model-value="(v) => patchEditingPreset((p) => ({...p, defaults: {...p.defaults, steps: parseClampedNum(v, 28, 1, 50, true)}}))"
                            />
                        </Field>
                        <Field label="CFG Scale">
                            <NumberInput
                                :model-value="String(editingPreset.defaults.scale)"
                                min="0"
                                max="20"
                                step="0.5"
                                size="sm"
                                @update:model-value="(v) => patchEditingPreset((p) => ({...p, defaults: {...p.defaults, scale: parseClampedNum(v, 5, 0, 20, false)}}))"
                            />
                        </Field>
                    </div>
                    <div class="nai-row-2">
                        <Field label="Sampler">
                            <Select
                                :model-value="editingPreset.defaults.sampler"
                                :options="samplerOptions"
                                size="sm"
                                @update:model-value="(v) => patchEditingPreset((p) => ({...p, defaults: {...p.defaults, sampler: v}}))"
                            />
                        </Field>
                        <Field label="Noise">
                            <Select
                                :model-value="editingPreset.defaults.noiseSchedule"
                                :options="noiseOptions"
                                size="sm"
                                @update:model-value="(v) => patchEditingPreset((p) => ({...p, defaults: {...p.defaults, noiseSchedule: v}}))"
                            />
                        </Field>
                    </div>
                    <div class="nai-row-2">
                        <Field label="CFG Rescale">
                            <NumberInput
                                :model-value="String(editingPreset.defaults.cfgRescale)"
                                min="0"
                                max="1"
                                step="0.05"
                                size="sm"
                                @update:model-value="(v) => patchEditingPreset((p) => ({...p, defaults: {...p.defaults, cfgRescale: parseClampedNum(v, 0, 0, 1, false)}}))"
                            />
                        </Field>
                        <Field label="UC Preset">
                            <Select
                                :model-value="String(editingPreset.defaults.ucPreset ?? 0)"
                                :options="ucPresetOptions"
                                size="sm"
                                @update:model-value="(v) => patchEditingPreset((p) => ({...p, defaults: {...p.defaults, ucPreset: parseClampedNum(v, 0, 0, 4, true)}}))"
                            />
                        </Field>
                    </div>
                    <div class="nai-switches">
                        <div class="nai-switch-row">
                            <span>默认开启 Variety+</span>
                            <Switch
                                :model-value="Boolean(editingPreset.defaults.varietyPlus)"
                                size="sm"
                                @update:model-value="(v) => patchEditingPreset((p) => ({...p, defaults: {...p.defaults, varietyPlus: v}}))"
                            />
                        </div>
                        <div class="nai-switch-row">
                            <span>NovelAI Quality Toggle</span>
                            <Switch
                                :model-value="Boolean(editingPreset.defaults.qualityToggle)"
                                size="sm"
                                @update:model-value="(v) => patchEditingPreset((p) => ({...p, defaults: {...p.defaults, qualityToggle: v}}))"
                            />
                        </div>
                        <div class="nai-switch-row">
                            <span>单张生图后自动存入 插图/</span>
                            <Switch
                                :model-value="Boolean(editingPreset.defaults.autoSaveToProject)"
                                size="sm"
                                @update:model-value="(v) => patchEditingPreset((p) => ({...p, defaults: {...p.defaults, autoSaveToProject: v}}))"
                            />
                        </div>
                    </div>
                    <Field label="本方案画师串 & 画质前缀">
                        <TagPromptEditor
                            :model-value="editingPreset.prompts.artistPrefix"
                            :store="props.store"
                            placeholder="输入画师串与质量词（支持 artist: 前缀与中文核验）…"
                            :rows="5"
                            @update:model-value="(v) => patchEditingPreset((p) => ({...p, prompts: {...p.prompts, artistPrefix: v}}))"
                        />
                    </Field>
                    <Field label="本方案全局负面提示词 (Global Negative)">
                        <TagPromptEditor
                            :model-value="editingPreset.prompts.globalNegative"
                            :store="props.store"
                            placeholder="输入全局负面提示词…"
                            :rows="5"
                            @update:model-value="(v) => patchEditingPreset((p) => ({...p, prompts: {...p.prompts, globalNegative: v}}))"
                        />
                    </Field>
                </template>
            </div>

            <div class="nai-card">
                <div class="nai-card__head">
                    <span class="nai-card__title">角色特征与服装库 ({{ props.store.bundle.value.characters.length }})</span>
                    <Button size="sm" variant="secondary" icon-class="i-lucide-plus" @click="createNewCharacter">新建</Button>
                </div>
                <div class="nai-row-grow">
                    <SearchSelect
                        v-model="editingCharId"
                        :options="characterSearchOptions"
                        placeholder="选择要编辑的角色…"
                        empty-text="暂无角色"
                        size="sm"
                    />
                    <IconButton
                        icon-class="i-lucide-trash-2"
                        aria-label="删除当前角色"
                        title="删除当前角色"
                        size="sm"
                        :disabled="!editingChar"
                        @click="requestDeleteEditingCharacter"
                    />
                </div>

                <template v-if="editingChar">
                    <div class="nai-row-2">
                        <Field label="中文名">
                            <Input v-model="editingChar.cnName" size="sm" />
                        </Field>
                        <Field label="英文名">
                            <Input v-model="editingChar.enName" size="sm" />
                        </Field>
                    </div>
                    <Field label="角色核心特征 (Prompt)">
                        <TagPromptEditor v-model="editingChar.traits" :store="props.store" :rows="4" />
                    </Field>
                    <Field label="角色专属负面词（可选）">
                        <TagPromptEditor v-model="editingChar.negativePrompt" :store="props.store" :rows="2" />
                    </Field>

                    <div class="nai-card__head">
                        <span class="nai-muted-label">服装预设 ({{ editingChar.outfits.length }})</span>
                        <Button size="sm" variant="subtle" icon-class="i-lucide-plus" @click="addOutfitToEditing">加服装</Button>
                    </div>
                    <div v-for="(outfit, oIdx) in editingChar.outfits" :key="oIdx" class="nai-char-chip">
                        <div class="nai-char-chip__top">
                            <strong>{{ outfit.name || "服装 #" + String(oIdx + 1) }}</strong>
                            <IconButton
                                icon-class="i-lucide-trash-2"
                                aria-label="删除服装"
                                title="删除服装"
                                size="sm"
                                @click="removeOutfitFromEditing(oIdx)"
                            />
                        </div>
                        <Input v-model="outfit.name" placeholder="服装名称" size="sm" />
                        <TagPromptEditor v-model="outfit.tags" :store="props.store" placeholder="服装 Tag" :rows="2" />
                    </div>
                </template>
            </div>

            <div class="nai-card">
                <span class="nai-card__title">备份与迁移工具</span>
                <div class="nai-switch-row">
                    <span>导出 JSON 时包含 API Key（默认脱敏）</span>
                    <Switch v-model="exportIncludeApiKey" size="sm" />
                </div>
                <div class="nai-row-2">
                    <Button size="sm" variant="secondary" icon-class="i-lucide-download" @click="handleExportJson">
                        导出 JSON 一体包
                    </Button>
                    <Button size="sm" variant="secondary" icon-class="i-lucide-upload" @click="showJsonBox = !showJsonBox">
                        导入 JSON 一体包
                    </Button>
                </div>
                <Button size="sm" variant="subtle" icon-class="i-lucide-folder-input" block @click="props.store.importLegacyFromProject()">
                    从当前作品旧 .nbook/ 导入角色
                </Button>
                <Button size="sm" variant="danger" block @click="requestResetPresets">
                    用内置预设更新默认方案与角色（保留密钥与自建方案）
                </Button>
                <div v-if="showJsonBox" class="nai-section">
                    <Textarea v-model="jsonIoText" placeholder="在此粘贴或复制完整 JSON 配置包（默认不含密钥，导入空密钥包将保留本机密钥）…" :rows="6" />
                    <div class="nai-row-2">
                        <CopyButton :text="jsonIoText" label="复制 JSON" />
                        <Button size="sm" variant="primary" @click="handleImportJson">确认导入</Button>
                    </div>
                </div>
            </div>
        </div>

        <!-- TAB 3: HISTORY -->
        <div v-else class="nai-section">
            <div class="nai-card__head">
                <span class="nai-card__title">最近生图记录 ({{ props.store.history.value.length }})</span>
                <Button size="sm" variant="subtle" :disabled="props.store.history.value.length === 0" @click="requestClearHistory">
                    清空
                </Button>
            </div>
            <p v-if="props.store.history.value.length === 0" class="nai-muted-label">还没有生图记录。</p>
            <div v-for="item in props.store.history.value" :key="item.id" class="nai-card">
                <div class="nai-card__head">
                    <div class="nai-row-inline">
                        <Badge tone="neutral" size="sm">Seed {{ item.seed }}</Badge>
                        <Badge tone="neutral" size="sm">{{ item.width }}×{{ item.height }}</Badge>
                    </div>
                    <IconButton
                        icon-class="i-lucide-trash-2"
                        aria-label="删除此记录"
                        title="删除此记录及缓存"
                        size="sm"
                        @click="props.store.deleteHistoryOne(item.id)"
                    />
                </div>
                <button
                    v-if="props.store.historyThumbUrls.value[item.id]"
                    type="button"
                    class="nai-history-thumb-btn"
                    title="点击放大查看"
                    @click="openHistoryLightbox(item)"
                >
                    <img
                        class="nai-history-thumb"
                        :src="props.store.historyThumbUrls.value[item.id]"
                        :alt="item.scenePrompt || '历史预览图'"
                    />
                </button>
                <p class="nai-muted-label">{{ item.model }} · {{ item.createdAt.slice(0, 19).replace('T', ' ') }}</p>
                <p v-if="historyParamsSummary(item)" class="nai-muted-label">{{ historyParamsSummary(item) }}</p>
                <p v-if="item.savedFileName" class="nai-muted-label">已保存：插图/{{ item.savedFileName }}</p>
                <p class="nai-history-prompt">{{ item.scenePrompt || "（无场景词）" }}</p>
                <Button
                    size="sm"
                    variant="secondary"
                    block
                    @click="() => { props.store.loadHistoryItem(item); activeTab = 'generate'; }"
                >
                    载入完整参数到生图页
                </Button>
            </div>
        </div>

        <!-- 大图预览灯箱 -->
        <ImagePreviewDialog
            v-model:open="lightboxOpen"
            :src="lightboxSrc"
            :alt="lightboxAlt"
            :download-name="lightboxDownloadName"
            :copy-text="lightboxCopyText"
            copy-label="复制完整 Prompt"
        />

        <!-- 危险操作确认框 -->
        <AlertDialog
            v-model:open="confirmOpen"
            :title="confirmTitle"
            :description="confirmDesc"
            :confirm-label="confirmActionLabel"
            cancel-label="取消"
            tone="danger"
            @confirm="handleConfirmed"
            @cancel="handleCancelled"
        />
    </div>
</template>

<style scoped>
.nai-panel {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    font-size: var(--text-sm);
    color: var(--text-main);
}

.nai-section {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
}

.nai-card {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding: var(--space-4);
    border-radius: var(--radius-panel);
    background: var(--bg-subtle);
    border: 1px solid var(--border-color);
}

.nai-card__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
}

.nai-card__title {
    font-weight: var(--weight-strong);
    color: var(--text-main);
}

.nai-row-inline {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-wrap: wrap;
}

.nai-char-chip {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
    border-radius: var(--radius-control);
    background: var(--bg-panel);
    border: 1px solid var(--border-color);
    transition: border-color var(--motion-fast) ease;
}

.nai-char-chip.is-selected {
    border-color: var(--accent-main);
}

.nai-char-chip__top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
}

.nai-char-name {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    min-width: 0;
}

.nai-char-dot {
    width: 18px;
    height: 18px;
    border-radius: var(--radius-pill);
    color: var(--text-inverse);
    font-size: var(--text-2xs);
    font-weight: var(--weight-strong);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
}

.nai-char-actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
}

.nai-pos-badge {
    border: 1px solid var(--border-color);
    background: var(--bg-subtle);
    color: var(--text-secondary);
    border-radius: var(--radius-control);
    padding: var(--space-1) var(--space-3);
    font-size: var(--text-2xs);
    font-family: var(--font-mono);
    cursor: pointer;
    line-height: var(--leading-ui);
}

.nai-pos-badge.is-manual {
    border-color: var(--accent-main);
    color: var(--text-main);
    font-weight: var(--weight-strong);
}

.nai-stage-wrap {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding: var(--space-4);
    border-radius: var(--radius-control);
    background: var(--bg-panel);
    border: 1px solid var(--border-color);
}

.nai-stage-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
}

.nai-stage {
    position: relative;
    margin: 0 auto;
    border: 1px solid var(--border-color);
    border-radius: var(--radius-control);
    background: var(--bg-input);
    overflow: hidden;
    cursor: crosshair;
    touch-action: none;
    user-select: none;
}

.nai-stage-grid {
    position: absolute;
    inset: 0;
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    grid-template-rows: repeat(5, 1fr);
    pointer-events: none;
}

.nai-stage-cell {
    border-right: 1px dashed var(--divider);
    border-bottom: 1px dashed var(--divider);
}

.nai-stage-cell:nth-child(5n) {
    border-right: none;
}

.nai-stage-cell:nth-child(n+21) {
    border-bottom: none;
}

.nai-stage-size-tag {
    position: absolute;
    right: var(--space-2);
    bottom: var(--space-1);
    font-size: var(--text-2xs);
    font-family: var(--font-mono);
    color: var(--text-muted);
    opacity: 0.8;
    pointer-events: none;
}

.nai-stage-pin {
    position: absolute;
    transform: translate(-50%, -50%);
    width: 22px;
    height: 22px;
    border-radius: var(--radius-pill);
    border: 2px solid var(--text-inverse);
    background: var(--pin-color, var(--accent-main));
    color: var(--text-inverse);
    font-size: var(--text-2xs);
    font-weight: var(--weight-strong);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: grab;
    box-shadow: var(--elevation-popover);
    padding: 0;
}

.nai-stage-pin.is-auto {
    opacity: 0.55;
    border-style: dashed;
}

.nai-stage-pin.is-active {
    transform: translate(-50%, -50%) scale(1.16);
    box-shadow: 0 0 0 2px var(--pin-color, var(--accent-main)), var(--elevation-popover);
    z-index: 2;
}

.nai-pos-editor {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding: var(--space-4);
    border-radius: var(--radius-control);
    background: var(--bg-subtle);
    border: 1px solid var(--border-color);
}

.nai-pos-editor__bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
}

.nai-grid-5x5 {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: var(--space-1);
}

.nai-grid-btn {
    border: 1px solid var(--border-color);
    background: var(--bg-panel);
    color: var(--text-secondary);
    border-radius: var(--radius-control);
    padding: var(--space-1) 0;
    font-size: var(--text-2xs);
    font-family: var(--font-mono);
    cursor: pointer;
    text-align: center;
}

.nai-grid-btn:hover {
    border-color: var(--border-strong);
    color: var(--text-main);
}

.nai-grid-btn.is-hit {
    background: var(--accent-main);
    border-color: var(--accent-main);
    color: var(--text-inverse);
    font-weight: var(--weight-strong);
}

.nai-axis-row {
    display: flex;
    align-items: center;
    gap: var(--space-3);
}

.nai-axis-label {
    font-size: var(--text-2xs);
    color: var(--text-secondary);
    width: 28px;
    flex-shrink: 0;
}

.nai-range {
    flex: 1;
    min-width: 0;
    accent-color: var(--accent-main);
}

.nai-num-mini {
    width: 56px;
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-control);
    border: 1px solid var(--border-color);
    background: var(--bg-input);
    color: var(--text-main);
    font-size: var(--text-2xs);
    font-family: var(--font-mono);
    text-align: right;
}

.nai-row-2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-3);
}

.nai-row-grow {
    display: flex;
    align-items: center;
    gap: var(--space-2);
}

.nai-row-grow > :first-child {
    flex: 1;
    min-width: 0;
}

.nai-switches {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
}

.nai-switch-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    font-size: var(--text-xs);
    color: var(--text-secondary);
}

.nai-toggles {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
}

.nai-notice {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
    border-radius: var(--radius-control);
    background: var(--status-warning-bg);
    border: 1px solid var(--status-warning-border);
    font-size: var(--text-xs);
}

.nai-alert {
    margin: 0;
    padding: var(--space-3);
    border-radius: var(--radius-control);
    font-size: var(--text-xs);
    overflow-wrap: anywhere;
}

.nai-alert--danger {
    color: var(--status-danger);
    background: var(--status-danger-bg);
    border: 1px solid var(--status-danger-border);
}

.nai-alert--info {
    color: var(--status-info);
    background: var(--status-info-bg);
    border: 1px solid var(--status-info-border);
}

.nai-muted-label {
    margin: 0;
    font-size: var(--text-xs);
    color: var(--text-muted);
    overflow-wrap: anywhere;
}

.nai-text-ok {
    color: var(--status-success);
}

.nai-text-err {
    color: var(--status-danger);
}

.nai-pre {
    margin: 0;
    padding: var(--space-3);
    border-radius: var(--radius-control);
    background: var(--bg-input);
    border: 1px solid var(--border-color);
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    white-space: pre-wrap;
    word-break: break-word;
    max-height: 180px;
    overflow: auto;
}

.nai-batch-strip {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: var(--space-2);
}

.nai-batch-thumb {
    position: relative;
    padding: 0;
    border: 2px solid var(--border-color);
    border-radius: var(--radius-control);
    overflow: hidden;
    background: var(--bg-input);
    aspect-ratio: 3 / 4;
    cursor: pointer;
}

.nai-batch-thumb.is-active {
    border-color: var(--accent-main);
}

.nai-batch-thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
}

.nai-batch-num {
    position: absolute;
    right: 2px;
    bottom: 2px;
    padding: 0 var(--space-1);
    border-radius: var(--radius-control);
    background: var(--overlay-bg);
    color: var(--text-inverse);
    font-size: var(--text-2xs);
    font-family: var(--font-mono);
}

.nai-preview-btn {
    padding: 0;
    border: none;
    background: transparent;
    cursor: zoom-in;
    display: block;
    width: 100%;
}

.nai-preview-img {
    width: 100%;
    height: auto;
    display: block;
    border-radius: var(--radius-control);
    border: 1px solid var(--border-color);
}

.nai-history-thumb-btn {
    padding: 0;
    border: none;
    background: transparent;
    cursor: zoom-in;
    display: block;
    width: 100%;
}

.nai-history-thumb {
    width: 100%;
    max-height: 180px;
    object-fit: contain;
    display: block;
    border-radius: var(--radius-control);
    border: 1px solid var(--border-color);
    background: var(--bg-input);
}

.nai-sticky-bar {
    position: sticky;
    top: 0;
    z-index: 2;
    padding-bottom: var(--space-2);
    background: var(--bg-panel);
}

.nai-history-prompt {
    margin: 0;
    font-size: var(--text-xs);
    color: var(--text-secondary);
    overflow-wrap: anywhere;
}
</style>
