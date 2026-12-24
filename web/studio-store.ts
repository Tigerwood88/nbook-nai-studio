import {computed, ref} from "vue";

import type {
    CharCenter,
    CharacterPreset,
    ConnectionTestResult,
    DefaultsConfig,
    GenerateOutput,
    HistoryEntry,
    PresetProfile,
    SelectedCharacter,
    StateChangedPayload,
    StudioBundle,
    TagSuggestion,
    TagValidationItem,
} from "../shared/contracts";
import {
    applyPresetSelection,
    assemblePrompts,
    cloneStudioData,
    EMPTY_STUDIO_BUNDLE,
    normalizeDefaults,
    normalizeStudioBundle,
} from "../shared/prompt-builder";
import {isKnownSizePreset, resolvePresetDimensions, snapDimension64} from "../shared/size-presets";

const CHUNK_SIZE = 256 * 1024; // 256 KiB raw -> ~341 KiB base64 (safely under 1 MiB RPC limit)

export type SelectedCharacterSlot = SelectedCharacter & {
    uid: string;
};

export interface StudioBridge {
    getState(): Promise<{ok: true; value: {bundle: StudioBundle; history: HistoryEntry[]}} | {ok: false; code: string; detail?: unknown}>;
    saveBundle(bundle: StudioBundle): Promise<{ok: true; value: {savedAt: string}} | {ok: false; code: string; detail?: unknown}>;
    resetDefaultPresets(): Promise<{ok: true; value: StudioBundle} | {ok: false; code: string; detail?: unknown}>;
    testConnection(endpoint?: string, apiKey?: string): Promise<{ok: true; value: ConnectionTestResult} | {ok: false; code: string; detail?: unknown}>;
    generate(
        input: {
            scenePrompt: string;
            sceneNegative: string;
            model: string;
            width: number;
            height: number;
            steps: number;
            scale: number;
            cfgRescale: number;
            sampler: string;
            noiseSchedule: string;
            seed: number | null;
            useArtistPrefix: boolean;
            useGlobalNegative: boolean;
            qualityToggle: boolean;
            ucPreset?: number;
            varietyPlus?: boolean;
            useCharacterPrompts?: boolean;
            selectedCharacters: SelectedCharacter[];
            filePrefix: string;
        },
        signal?: AbortSignal,
    ): Promise<{ok: true; value: GenerateOutput} | {ok: false; code: string; detail?: unknown}>;
    readImageChunk(historyId: string, offset: number, length: number): Promise<
        {ok: true; value: {chunkBase64: string; totalBytes: number; eof: boolean}} | {ok: false; code: string; detail?: unknown}
    >;
    markSaved(historyId: string, fileName: string): Promise<void>;
    deleteHistoryItem(historyId: string): Promise<boolean>;
    clearHistory(): Promise<void>;
    suggestTags(query: string, limit?: number, artistOnly?: boolean): Promise<TagSuggestion[]>;
    validateTags(items: Array<{query: string; normalized: string; hasArtistPrefix: boolean}>, checkOnline?: boolean): Promise<TagValidationItem[]>;
    saveCachedIllustration(historyId: string, fileName: string): Promise<{ok: true; relativePath: string} | {ok: false; message: string}>;
    saveIllustrationChunks(fileName: string, chunksBase64: string[]): Promise<{ok: true; relativePath: string} | {ok: false; message: string}>;
    listMarkdownFiles(): Promise<string[]>;
    appendImage(
        relPath: string,
        alt: string,
        fileName: string,
        title: string,
        position?: "end" | "after-h1",
    ): Promise<{ok: true; markdownLine: string} | {ok: false; message: string}>;
    importLegacyCharacters(): Promise<{ok: true; characters: CharacterPreset[]} | {ok: false; message: string}>;
}

export type GenerationResult = GenerateOutput & {
    previewUrl: string;
    savedFileName: string | null;
};

let uidCounter = 0;
function nextSlotUid(): string {
    uidCounter += 1;
    return "slot-" + String(uidCounter);
}

function errText(res: {code: string; detail?: unknown}): string {
    if (res.detail && typeof res.detail === "object" && "message" in res.detail) {
        return String((res.detail as {message: unknown}).message);
    }
    if (typeof res.detail === "string" && res.detail) return res.detail;
    return res.code;
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
    const bin = atob(b64);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i += 1) {
        out[i] = bin.charCodeAt(i);
    }
    return out;
}

function clampUnit(n: number): number {
    return Math.min(1, Math.max(0, Math.round(n * 100) / 100));
}

function parseFinite(raw: string, fallback: number, min: number, max: number, roundInt = false): number {
    const trimmed = raw.trim();
    if (!trimmed) return fallback;
    const n = Number(trimmed);
    if (!Number.isFinite(n)) return fallback;
    const clamped = Math.min(max, Math.max(min, n));
    return roundInt ? Math.round(clamped) : clamped;
}

function stripSlotUids(slots: ReadonlyArray<SelectedCharacterSlot>): SelectedCharacter[] {
    return slots.map((sel) => ({
        id: sel.id,
        outfitIndex: sel.outfitIndex,
        ...(sel.prompt?.trim() ? {prompt: sel.prompt.trim()} : {}),
        ...(sel.negative?.trim() ? {negative: sel.negative.trim()} : {}),
        ...(sel.center ? {center: {x: clampUnit(sel.center.x), y: clampUnit(sel.center.y)}} : {}),
    }));
}

export function createStudioStore(bridge: StudioBridge) {
    const ready = ref(false);
    const busy = ref(false);
    const saving = ref(false);
    const testingConnection = ref(false);
    const errorMessage = ref<string | null>(null);
    const statusMessage = ref<string | null>(null);
    const externalUpdateNotice = ref<string | null>(null);
    const connectionResult = ref<ConnectionTestResult | null>(null);
    const batchProgress = ref<string | null>(null);

    const bundle = ref<StudioBundle>(normalizeStudioBundle(EMPTY_STUDIO_BUNDLE));
    const savedHash = ref("");
    const history = ref<HistoryEntry[]>([]);
    const projectFiles = ref<string[]>([]);

    const scenePrompt = ref("");
    const sceneNegative = ref("");
    const sizePreset = ref(bundle.value.defaults.sizePreset);
    const customWidth = ref(String(bundle.value.defaults.customWidth ?? 832));
    const customHeight = ref(String(bundle.value.defaults.customHeight ?? 1216));
    const model = ref(bundle.value.defaults.model);
    const sampler = ref(bundle.value.defaults.sampler);
    const noiseSchedule = ref(bundle.value.defaults.noiseSchedule);
    const steps = ref(String(bundle.value.defaults.steps));
    const scale = ref(String(bundle.value.defaults.scale));
    const cfgRescale = ref(String(bundle.value.defaults.cfgRescale));
    const ucPreset = ref(String(bundle.value.defaults.ucPreset ?? 0));
    const varietyPlus = ref(Boolean(bundle.value.defaults.varietyPlus));
    const autoSaveToProject = ref(bundle.value.defaults.autoSaveToProject);
    const seedInput = ref("");
    const filePrefix = ref("nai");
    const batchCount = ref("1");
    const useArtistPrefix = ref(true);
    const useGlobalNegative = ref(true);
    const qualityToggle = ref(bundle.value.defaults.qualityToggle);
    const useCharacterPrompts = ref(true);
    const selectedCharacters = ref<SelectedCharacterSlot[]>([]);

    const batchResults = ref<GenerationResult[]>([]);
    const activeResultIndex = ref(0);
    const lastResult = computed<GenerationResult | null>(() => batchResults.value[activeResultIndex.value] ?? null);

    const targetMdPath = ref("");
    const insertAlt = ref("NovelAI 生成图片");
    const insertPosition = ref<"end" | "after-h1">("end");

    // Thumbnail URL cache for History tab
    const historyThumbUrls = ref<Record<string, string>>({});
    const thumbLoading = new Set<string>();

    // Frontend tag validation cache (only caches definitive valid/alias/deprecated/local results)
    const tagValidationCache = new Map<string, TagValidationItem>();

    let activeAbortController: AbortController | null = null;
    let ignoreSelfEventsUntil = 0;

    const dirty = computed(() => JSON.stringify(bundle.value) !== savedHash.value);

    const presets = computed<PresetProfile[]>(() => bundle.value.presets ?? []);
    const activePresetId = computed<string>(() => bundle.value.activePresetId ?? presets.value[0]?.id ?? "default");
    const activePreset = computed<PresetProfile | undefined>(() =>
        presets.value.find((p) => p.id === activePresetId.value) ?? presets.value[0],
    );

    const resolvedSize = computed(() =>
        resolvePresetDimensions(sizePreset.value, customWidth.value, customHeight.value),
    );

    const previewPrompts = computed(() =>
        assemblePrompts(bundle.value, {
            model: model.value,
            scenePrompt: scenePrompt.value,
            sceneNegative: sceneNegative.value,
            useArtistPrefix: useArtistPrefix.value,
            useGlobalNegative: useGlobalNegative.value,
            useCharacterPrompts: useCharacterPrompts.value,
            selectedCharacters: selectedCharacters.value,
        }),
    );

    const markdownSnippet = computed(() => {
        if (!lastResult.value || !lastResult.value.savedFileName) return "";
        const rel = targetMdPath.value;
        const depth = rel ? Math.max(0, rel.split("/").length - 1) : 1;
        const prefix = "../".repeat(depth);
        const alt = insertAlt.value.trim() || "NovelAI 生成图片";
        const title = "seed " + String(lastResult.value.seed) + " | " + String(lastResult.value.width) + "x" + String(lastResult.value.height);
        return "![" + alt + "](" + prefix + "插图/" + lastResult.value.savedFileName + ' "' + title + '")';
    });

    function revokeBatchResults() {
        for (const r of batchResults.value) {
            if (r.previewUrl) URL.revokeObjectURL(r.previewUrl);
        }
        batchResults.value = [];
        activeResultIndex.value = 0;
    }

    function revokeThumb(historyId: string) {
        const url = historyThumbUrls.value[historyId];
        if (url) {
            URL.revokeObjectURL(url);
            const next = {...historyThumbUrls.value};
            delete next[historyId];
            historyThumbUrls.value = next;
        }
    }

    function revokeAllThumbs() {
        for (const url of Object.values(historyThumbUrls.value)) {
            if (url) URL.revokeObjectURL(url);
        }
        historyThumbUrls.value = {};
        thumbLoading.clear();
    }

    function syncDefaultsFromBundle(b: StudioBundle) {
        const d = normalizeDefaults(b.defaults);
        model.value = d.model;
        sampler.value = d.sampler;
        noiseSchedule.value = d.noiseSchedule;
        steps.value = String(d.steps);
        scale.value = String(d.scale);
        cfgRescale.value = String(d.cfgRescale);
        sizePreset.value = d.sizePreset;
        if (d.customWidth) customWidth.value = String(d.customWidth);
        if (d.customHeight) customHeight.value = String(d.customHeight);
        qualityToggle.value = d.qualityToggle;
        autoSaveToProject.value = d.autoSaveToProject;
        ucPreset.value = String(d.ucPreset ?? 0);
        varietyPlus.value = Boolean(d.varietyPlus);
    }

    function buildLiveDefaults(): DefaultsConfig {
        const w = snapDimension64(customWidth.value, 832);
        const h = snapDimension64(customHeight.value, 1216);
        return {
            model: model.value,
            sampler: sampler.value,
            noiseSchedule: noiseSchedule.value,
            steps: parseFinite(steps.value, 28, 1, 50, true),
            scale: parseFinite(scale.value, 5, 0, 20, false),
            cfgRescale: parseFinite(cfgRescale.value, 0, 0, 1, false),
            sizePreset: sizePreset.value,
            customWidth: w,
            customHeight: h,
            qualityToggle: qualityToggle.value,
            autoSaveToProject: autoSaveToProject.value,
            ucPreset: parseFinite(ucPreset.value, 0, 0, 4, true),
            varietyPlus: varietyPlus.value,
        };
    }

    function syncActivePresetFromTopLevel(): void {
        const cur = normalizeStudioBundle(bundle.value);
        const aid = cur.activePresetId;
        const nextPresets = (cur.presets ?? []).map((p) =>
            p.id === aid
                ? {
                    ...p,
                    defaults: cloneStudioData(bundle.value.defaults),
                    prompts: cloneStudioData(bundle.value.prompts),
                }
                : p,
        );
        bundle.value = {
            ...bundle.value,
            activePresetId: aid,
            presets: nextPresets,
        };
    }

    function selectPreset(presetId: string): void {
        errorMessage.value = null;
        const next = applyPresetSelection(bundle.value, presetId);
        bundle.value = next;
        syncDefaultsFromBundle(next);
        const name = next.presets?.find((p) => p.id === next.activePresetId)?.name ?? presetId;
        statusMessage.value = `已切换至预设「${name}」`;
    }

    async function saveCurrentToActivePreset(): Promise<boolean> {
        const liveDefaults = buildLiveDefaults();
        const cur = normalizeStudioBundle(bundle.value);
        const aid = cur.activePresetId ?? "default";
        const nextPresets = (cur.presets ?? []).map((p) =>
            p.id === aid
                ? {
                    ...p,
                    defaults: cloneStudioData(liveDefaults),
                    prompts: cloneStudioData(bundle.value.prompts),
                }
                : p,
        );
        bundle.value = {
            ...cur,
            defaults: liveDefaults,
            prompts: cloneStudioData(bundle.value.prompts),
            presets: nextPresets,
        };
        const ok = await saveConfig(false);
        if (ok) {
            const name = nextPresets.find((p) => p.id === aid)?.name ?? "当前预设";
            statusMessage.value = `已将当前参数与提示词保存到预设「${name}」`;
        }
        return ok;
    }

    async function createPreset(name: string, fromLive = true): Promise<boolean> {
        const trimmed = name.trim();
        if (!trimmed) {
            errorMessage.value = "请输入预设名称";
            return false;
        }
        const cur = normalizeStudioBundle(bundle.value);
        const id = "preset-" + String(Date.now()).slice(-7);
        const defaultsSource = fromLive ? buildLiveDefaults() : cloneStudioData(cur.defaults);
        const promptsSource = cloneStudioData(bundle.value.prompts);
        const newProfile: PresetProfile = {
            id,
            name: trimmed,
            defaults: defaultsSource,
            prompts: promptsSource,
        };
        const next: StudioBundle = {
            ...cur,
            activePresetId: id,
            defaults: cloneStudioData(defaultsSource),
            prompts: cloneStudioData(promptsSource),
            presets: [...(cur.presets ?? []), newProfile],
        };
        bundle.value = next;
        syncDefaultsFromBundle(next);
        const ok = await saveConfig(false);
        if (ok) {
            statusMessage.value = `已新建并切换到预设「${trimmed}」`;
        }
        return ok;
    }

    function updatePresetMeta(presetId: string, updater: (p: PresetProfile) => PresetProfile): void {
        const cur = normalizeStudioBundle(bundle.value);
        const nextPresets = (cur.presets ?? []).map((p) => (p.id === presetId ? updater(p) : p));
        let next: StudioBundle = {...cur, presets: nextPresets};
        if (presetId === cur.activePresetId) {
            const active = nextPresets.find((p) => p.id === presetId);
            if (active) {
                next = {
                    ...next,
                    defaults: cloneStudioData(active.defaults),
                    prompts: cloneStudioData(active.prompts),
                };
                syncDefaultsFromBundle(next);
            }
        }
        bundle.value = next;
    }

    async function deletePreset(presetId: string): Promise<boolean> {
        const cur = normalizeStudioBundle(bundle.value);
        const list = cur.presets ?? [];
        if (list.length <= 1) {
            errorMessage.value = "至少需要保留 1 套配置预设";
            return false;
        }
        const removed = list.find((p) => p.id === presetId);
        const remaining = list.filter((p) => p.id !== presetId);
        const nextActiveId = cur.activePresetId === presetId ? remaining[0]!.id : cur.activePresetId!;
        const next = applyPresetSelection({...cur, presets: remaining}, nextActiveId);
        bundle.value = next;
        syncDefaultsFromBundle(next);
        const ok = await saveConfig(false);
        if (ok) {
            statusMessage.value = `已删除预设「${removed?.name ?? presetId}」`;
        }
        return ok;
    }

    function swapDimensions(): void {
        const {width, height} = resolvedSize.value;
        const swappedKey = `${String(height)}x${String(width)}`;
        if (isKnownSizePreset(swappedKey)) {
            sizePreset.value = swappedKey;
        } else {
            sizePreset.value = "custom";
            customWidth.value = String(height);
            customHeight.value = String(width);
        }
    }

    async function fetchImageBlob(historyId: string): Promise<{ok: true; previewUrl: string; chunksBase64: string[]} | {ok: false; message: string}> {
        const chunksBase64: string[] = [];
        const byteParts: Uint8Array<ArrayBuffer>[] = [];
        let offset = 0;
        while (true) {
            const res = await bridge.readImageChunk(historyId, offset, CHUNK_SIZE);
            if (!res.ok) {
                return {ok: false, message: errText(res)};
            }
            if (res.value.chunkBase64) {
                chunksBase64.push(res.value.chunkBase64);
                const bytes = base64ToBytes(res.value.chunkBase64);
                byteParts.push(bytes);
                offset += bytes.byteLength;
            }
            if (res.value.eof || res.value.chunkBase64 === "") break;
        }
        const blob = new Blob(byteParts, {type: "image/png"});
        const previewUrl = URL.createObjectURL(blob);
        return {ok: true, previewUrl, chunksBase64};
    }

    async function ensureHistoryThumb(historyId: string): Promise<void> {
        if (!historyId || historyThumbUrls.value[historyId] || thumbLoading.has(historyId)) return;
        thumbLoading.add(historyId);
        try {
            const loaded = await fetchImageBlob(historyId);
            if (loaded.ok) {
                // Only keep if still in current history list
                if (history.value.some((h) => h.id === historyId)) {
                    historyThumbUrls.value = {
                        ...historyThumbUrls.value,
                        [historyId]: loaded.previewUrl,
                    };
                } else {
                    URL.revokeObjectURL(loaded.previewUrl);
                }
            }
        } finally {
            thumbLoading.delete(historyId);
        }
    }

    async function loadHistoryThumbs(): Promise<void> {
        const ids = history.value
            .map((h) => h.id)
            .filter((id) => !historyThumbUrls.value[id] && !thumbLoading.has(id));
        // Load in small batches of 3 to stay snappy
        for (let i = 0; i < ids.length; i += 3) {
            await Promise.all(ids.slice(i, i + 3).map((id) => ensureHistoryThumb(id)));
        }
    }

    async function loadInitial(): Promise<void> {
        errorMessage.value = null;
        externalUpdateNotice.value = null;
        const res = await bridge.getState();
        if (res.ok) {
            bundle.value = normalizeStudioBundle(res.value.bundle);
            savedHash.value = JSON.stringify(bundle.value);
            history.value = res.value.history;
            syncDefaultsFromBundle(bundle.value);
            ready.value = true;
        } else {
            errorMessage.value = "读取配置失败：" + errText(res);
            ready.value = true;
        }
        await refreshProjectFiles();
    }

    async function handleExternalStateChange(payload: StateChangedPayload): Promise<void> {
        if (Date.now() < ignoreSelfEventsUntil && payload.kind === "bundle") {
            return;
        }
        const res = await bridge.getState();
        if (!res.ok) return;

        // Prune thumb URLs for removed history entries
        const liveIds = new Set(res.value.history.map((h) => h.id));
        for (const id of Object.keys(historyThumbUrls.value)) {
            if (!liveIds.has(id)) revokeThumb(id);
        }
        history.value = res.value.history;

        if (payload.kind === "bundle" || payload.kind === "all") {
            const incoming = normalizeStudioBundle(res.value.bundle);
            const incomingHash = JSON.stringify(incoming);
            if (incomingHash === savedHash.value) return;

            if (!dirty.value && !saving.value) {
                bundle.value = incoming;
                savedHash.value = incomingHash;
                externalUpdateNotice.value = null;
            } else if (!saving.value) {
                externalUpdateNotice.value = "检测到外部更新（如 Agent 修改了角色或预设），点此重新载入以免覆盖";
            }
        }
    }

    async function reloadFromServer(): Promise<void> {
        externalUpdateNotice.value = null;
        await loadInitial();
        statusMessage.value = "已重新载入服务端最新配置与角色库";
    }

    async function refreshProjectFiles(): Promise<void> {
        const files = await bridge.listMarkdownFiles();
        projectFiles.value = files;
        if (!targetMdPath.value && files.length > 0) {
            targetMdPath.value = files[0]!;
        }
    }

    async function saveConfig(syncTop = true): Promise<boolean> {
        saving.value = true;
        errorMessage.value = null;
        statusMessage.value = null;
        if (syncTop) {
            syncActivePresetFromTopLevel();
        }
        const payload = normalizeStudioBundle(bundle.value);
        ignoreSelfEventsUntil = Date.now() + 1500;
        const res = await bridge.saveBundle(payload);
        saving.value = false;
        if (!res.ok) {
            errorMessage.value = "保存失败：" + errText(res);
            return false;
        }
        bundle.value = payload;
        savedHash.value = JSON.stringify(payload);
        externalUpdateNotice.value = null;
        statusMessage.value = "配置与全部预设已保存";
        return true;
    }

    async function testApiConnection(): Promise<void> {
        if (testingConnection.value) return;
        testingConnection.value = true;
        errorMessage.value = null;
        connectionResult.value = null;
        const res = await bridge.testConnection(
            bundle.value.api.endpoint,
            bundle.value.api.apiKey,
        );
        testingConnection.value = false;
        if (!res.ok) {
            errorMessage.value = errText(res);
            return;
        }
        connectionResult.value = res.value;
        if (res.value.connected) {
            statusMessage.value = res.value.message;
        } else {
            errorMessage.value = res.value.message;
        }
    }

    async function resetPresets(): Promise<void> {
        saving.value = true;
        errorMessage.value = null;
        ignoreSelfEventsUntil = Date.now() + 1500;
        const res = await bridge.resetDefaultPresets();
        saving.value = false;
        if (!res.ok) {
            errorMessage.value = "恢复失败：" + errText(res);
            return;
        }
        bundle.value = normalizeStudioBundle(res.value);
        savedHash.value = JSON.stringify(bundle.value);
        externalUpdateNotice.value = null;
        syncDefaultsFromBundle(bundle.value);
        statusMessage.value = "已更新内置画师串、负面词与角色预设（保留了密钥与自定义预设方案）";
    }

    async function importLegacyFromProject(): Promise<void> {
        errorMessage.value = null;
        const res = await bridge.importLegacyCharacters();
        if (!res.ok) {
            errorMessage.value = res.message;
            return;
        }
        if (res.characters.length === 0) {
            statusMessage.value = "当前作品的旧 .nbook/text-to-image/ 目录没有找到角色档案";
            return;
        }
        const existingMap = new Map(bundle.value.characters.map((c, i) => [c.id, i]));
        const nextChars = [...bundle.value.characters];
        let added = 0;
        let updated = 0;
        for (const ch of res.characters) {
            const idx = existingMap.get(ch.id);
            if (idx === undefined) {
                nextChars.push(ch);
                added += 1;
            } else {
                nextChars[idx] = ch;
                updated += 1;
            }
        }
        bundle.value = {...bundle.value, characters: nextChars};
        statusMessage.value = "已导入角色：新增 " + String(added) + " 个，更新 " + String(updated) + " 个（请点保存）";
    }

    async function persistIllustrationToProject(
        historyId: string,
        fileName: string,
    ): Promise<{ok: true; relativePath: string} | {ok: false; message: string}> {
        // Fast path: zero-copy read from user:// cache directly in project entry
        const direct = await bridge.saveCachedIllustration(historyId, fileName);
        if (direct.ok) return direct;

        // Safe fallback: fetch chunks via server and upload to project
        const loaded = await fetchImageBlob(historyId);
        if (!loaded.ok) {
            return {ok: false, message: direct.message + "（回退读取失败：" + loaded.message + "）"};
        }
        URL.revokeObjectURL(loaded.previewUrl);
        return await bridge.saveIllustrationChunks(fileName, loaded.chunksBase64);
    }

    function cancelGeneration(): void {
        if (activeAbortController) {
            activeAbortController.abort();
            activeAbortController = null;
        }
        batchProgress.value = "正在取消…";
    }

    async function generateImage(): Promise<void> {
        if (busy.value) return;
        busy.value = true;
        errorMessage.value = null;
        statusMessage.value = null;

        if (dirty.value) {
            const ok = await saveConfig();
            if (!ok) {
                busy.value = false;
                return;
            }
        }

        const totalRuns = Math.min(4, Math.max(1, Math.round(Number(batchCount.value) || 1)));
        const baseSeed = seedInput.value.trim() === ""
            ? null
            : Math.max(0, Math.floor(Number(seedInput.value) || 0));
        const {width, height} = resolvedSize.value;

        const controller = new AbortController();
        activeAbortController = controller;

        const cleanChars = stripSlotUids(selectedCharacters.value);
        const liveSteps = parseFinite(steps.value, 28, 1, 50, true);
        const liveScale = parseFinite(scale.value, 5, 0, 20, false);
        const liveCfgRescale = parseFinite(cfgRescale.value, 0, 0, 1, false);
        const liveUcPreset = parseFinite(ucPreset.value, 0, 0, 4, true);

        const nextBatch: GenerationResult[] = [];
        let cancelled = false;

        try {
            for (let runIdx = 0; runIdx < totalRuns; runIdx += 1) {
                if (controller.signal.aborted) {
                    cancelled = true;
                    break;
                }
                batchProgress.value = totalRuns > 1
                    ? `正在向 NovelAI 生成第 ${String(runIdx + 1)} / ${String(totalRuns)} 张…`
                    : "正在向 NovelAI 生成…";

                const runSeed = baseSeed !== null ? baseSeed + runIdx : null;
                const res = await bridge.generate({
                    scenePrompt: scenePrompt.value,
                    sceneNegative: sceneNegative.value,
                    model: model.value,
                    width,
                    height,
                    steps: liveSteps,
                    scale: liveScale,
                    cfgRescale: liveCfgRescale,
                    sampler: sampler.value,
                    noiseSchedule: noiseSchedule.value,
                    seed: runSeed,
                    useArtistPrefix: useArtistPrefix.value,
                    useGlobalNegative: useGlobalNegative.value,
                    qualityToggle: qualityToggle.value,
                    ucPreset: liveUcPreset,
                    varietyPlus: varietyPlus.value,
                    useCharacterPrompts: useCharacterPrompts.value,
                    selectedCharacters: cleanChars,
                    filePrefix: filePrefix.value || "nai",
                }, controller.signal);

                if (controller.signal.aborted) {
                    cancelled = true;
                    break;
                }

                if (!res.ok) {
                    if (nextBatch.length === 0) {
                        errorMessage.value = errText(res);
                    } else {
                        errorMessage.value = `第 ${String(runIdx + 1)} 张失败：${errText(res)}（前 ${String(nextBatch.length)} 张已保留）`;
                    }
                    break;
                }

                const loaded = await fetchImageBlob(res.value.historyId);
                if (!loaded.ok) {
                    errorMessage.value = "分片读取图片失败：" + loaded.message;
                    break;
                }

                let savedFileName: string | null = null;
                // Only auto-save immediately for single-image runs; multi-card batches let the author pick favorites
                if (totalRuns === 1 && autoSaveToProject.value) {
                    const saved = await persistIllustrationToProject(res.value.historyId, res.value.suggestedFileName);
                    if (saved.ok) {
                        savedFileName = res.value.suggestedFileName;
                        await bridge.markSaved(res.value.historyId, savedFileName);
                        statusMessage.value = "生图完成并已保存到 " + saved.relativePath;
                    } else {
                        statusMessage.value = "生图完成，但写入当前作品失败：" + saved.message;
                    }
                }

                const item: GenerationResult = {
                    ...res.value,
                    previewUrl: loaded.previewUrl,
                    savedFileName,
                };
                nextBatch.push(item);

                // Immediately reflect generated image(s) as each card arrives
                if (runIdx === 0) {
                    revokeBatchResults();
                }
                batchResults.value = [...nextBatch];
                activeResultIndex.value = nextBatch.length - 1;
            }
        } finally {
            activeAbortController = null;
            batchProgress.value = null;
            busy.value = false;
        }

        if (cancelled) {
            statusMessage.value = nextBatch.length > 0
                ? `已取消剩余任务（已保留前 ${String(nextBatch.length)} 张）`
                : "已取消生图";
        } else if (totalRuns > 1 && nextBatch.length > 0 && !errorMessage.value) {
            statusMessage.value = `批量抽卡完成（共 ${String(nextBatch.length)} 张），点击缩略图挑选后保存`;
        } else if (totalRuns === 1 && nextBatch.length === 1 && !autoSaveToProject.value && !errorMessage.value) {
            statusMessage.value = "生图完成（未自动保存）";
        }

        const stateRes = await bridge.getState();
        if (stateRes.ok) history.value = stateRes.value.history;
    }

    async function saveLastResultManually(): Promise<void> {
        const target = lastResult.value;
        if (!target) return;
        errorMessage.value = null;
        const saved = await persistIllustrationToProject(target.historyId, target.suggestedFileName);
        if (!saved.ok) {
            errorMessage.value = saved.message;
            return;
        }
        const fileName = target.suggestedFileName;
        const idx = activeResultIndex.value;
        const updatedList = [...batchResults.value];
        if (updatedList[idx]) {
            updatedList[idx] = {...updatedList[idx]!, savedFileName: fileName};
            batchResults.value = updatedList;
        }
        await bridge.markSaved(target.historyId, fileName);
        statusMessage.value = "已保存到 " + saved.relativePath;
    }

    async function appendLastResultToMarkdown(): Promise<void> {
        if (!lastResult.value) return;
        errorMessage.value = null;
        let fileName = lastResult.value.savedFileName;
        if (!fileName) {
            await saveLastResultManually();
            fileName = lastResult.value?.savedFileName ?? null;
            if (!fileName) return;
        }
        if (!targetMdPath.value) {
            errorMessage.value = "请先选择要插入的 Markdown 文件";
            return;
        }
        const title = "seed " + String(lastResult.value.seed) + " | " + String(lastResult.value.width) + "x" + String(lastResult.value.height);
        const res = await bridge.appendImage(
            targetMdPath.value,
            insertAlt.value,
            fileName,
            title,
            insertPosition.value,
        );
        if (!res.ok) {
            errorMessage.value = "插入失败：" + res.message;
            return;
        }
        statusMessage.value = insertPosition.value === "after-h1"
            ? "已将插图插入 " + targetMdPath.value + " 标题正下方"
            : "已将插图追加到 " + targetMdPath.value;
    }

    function addCharacterToScene(charId: string): number {
        if (!charId) return -1;
        const nextIdx = selectedCharacters.value.length;
        selectedCharacters.value = [
            ...selectedCharacters.value,
            {uid: nextSlotUid(), id: charId, outfitIndex: null, prompt: "", negative: "", center: null},
        ];
        return nextIdx;
    }

    function removeCharacterFromScene(uid: string): void {
        selectedCharacters.value = selectedCharacters.value.filter((item) => item.uid !== uid);
    }

    function setCharacterCenter(index: number, center: CharCenter | null): void {
        const list = [...selectedCharacters.value];
        const target = list[index];
        if (!target) return;
        list[index] = {
            ...target,
            center: center ? {x: clampUnit(center.x), y: clampUnit(center.y)} : null,
        };
        selectedCharacters.value = list;
    }

    async function loadHistoryItem(entry: HistoryEntry): Promise<void> {
        scenePrompt.value = entry.scenePrompt;
        if (typeof entry.sceneNegative === "string") sceneNegative.value = entry.sceneNegative;
        seedInput.value = String(entry.seed);
        model.value = entry.model;
        if (typeof entry.steps === "number") steps.value = String(entry.steps);
        if (typeof entry.scale === "number") scale.value = String(entry.scale);
        if (typeof entry.cfgRescale === "number") cfgRescale.value = String(entry.cfgRescale);
        if (typeof entry.sampler === "string") sampler.value = entry.sampler;
        if (typeof entry.noiseSchedule === "string") noiseSchedule.value = entry.noiseSchedule;
        if (typeof entry.qualityToggle === "boolean") qualityToggle.value = entry.qualityToggle;
        if (typeof entry.ucPreset === "number") ucPreset.value = String(entry.ucPreset);
        if (typeof entry.varietyPlus === "boolean") varietyPlus.value = entry.varietyPlus;
        if (typeof entry.useArtistPrefix === "boolean") useArtistPrefix.value = entry.useArtistPrefix;
        if (typeof entry.useGlobalNegative === "boolean") useGlobalNegative.value = entry.useGlobalNegative;
        if (typeof entry.useCharacterPrompts === "boolean") useCharacterPrompts.value = entry.useCharacterPrompts;
        if (Array.isArray(entry.selectedCharacters)) {
            selectedCharacters.value = entry.selectedCharacters.map((c) => ({
                uid: nextSlotUid(),
                id: c.id,
                outfitIndex: c.outfitIndex,
                prompt: c.prompt ?? "",
                negative: c.negative ?? "",
                center: c.center ? {x: c.center.x, y: c.center.y} : null,
            }));
        }

        const presetKey = String(entry.width) + "x" + String(entry.height);
        if (isKnownSizePreset(presetKey)) {
            sizePreset.value = presetKey;
        } else {
            sizePreset.value = "custom";
            customWidth.value = String(entry.width);
            customHeight.value = String(entry.height);
        }

        const loaded = await fetchImageBlob(entry.id);
        if (loaded.ok) {
            revokeBatchResults();
            batchResults.value = [{
                historyId: entry.id,
                byteLength: 0,
                seed: entry.seed,
                width: entry.width,
                height: entry.height,
                model: entry.model,
                finalPositive: entry.finalPositive,
                finalNegative: entry.finalNegative,
                suggestedFileName: entry.savedFileName || ("nai-" + String(entry.seed) + ".png"),
                previewUrl: loaded.previewUrl,
                savedFileName: entry.savedFileName,
            }];
            activeResultIndex.value = 0;
        }
        statusMessage.value = "已载入历史记录的完整参数、角色与 Seed";
    }

    async function deleteHistoryOne(historyId: string): Promise<void> {
        const ok = await bridge.deleteHistoryItem(historyId);
        if (ok) {
            revokeThumb(historyId);
            history.value = history.value.filter((h) => h.id !== historyId);
            statusMessage.value = "已删除该条生图记录与缓存";
        }
    }

    async function clearAllHistory(): Promise<void> {
        await bridge.clearHistory();
        revokeAllThumbs();
        history.value = [];
        statusMessage.value = "历史记录与图片缓存已清空";
    }

    async function validateTagsCached(
        items: Array<{query: string; normalized: string; hasArtistPrefix: boolean}>,
        checkOnline = true,
    ): Promise<TagValidationItem[]> {
        const uncached: Array<{query: string; normalized: string; hasArtistPrefix: boolean}> = [];
        for (const it of items) {
            if (!tagValidationCache.has(it.query)) {
                uncached.push(it);
            }
        }
        if (uncached.length > 0) {
            const fetched = await bridge.validateTags(uncached, checkOnline);
            for (const r of fetched) {
                // Only cache definitive hits or local misses without online retry needed
                if (r.status !== "unknown" || r.source === "local") {
                    tagValidationCache.set(r.query, r);
                }
            }
            const fetchedMap = new Map(fetched.map((r) => [r.query, r]));
            return items
                .map((it) => fetchedMap.get(it.query) ?? tagValidationCache.get(it.query))
                .filter((r): r is TagValidationItem => r !== undefined);
        }
        return items
            .map((it) => tagValidationCache.get(it.query))
            .filter((r): r is TagValidationItem => r !== undefined);
    }

    return {
        ready,
        busy,
        saving,
        testingConnection,
        dirty,
        errorMessage,
        statusMessage,
        externalUpdateNotice,
        connectionResult,
        batchProgress,
        bundle,
        presets,
        activePresetId,
        activePreset,
        history,
        historyThumbUrls,
        projectFiles,
        scenePrompt,
        sceneNegative,
        sizePreset,
        customWidth,
        customHeight,
        model,
        sampler,
        noiseSchedule,
        steps,
        scale,
        cfgRescale,
        ucPreset,
        varietyPlus,
        autoSaveToProject,
        seedInput,
        filePrefix,
        batchCount,
        useArtistPrefix,
        useGlobalNegative,
        qualityToggle,
        useCharacterPrompts,
        selectedCharacters,
        batchResults,
        activeResultIndex,
        lastResult,
        targetMdPath,
        insertAlt,
        insertPosition,
        resolvedSize,
        previewPrompts,
        markdownSnippet,
        loadInitial,
        handleExternalStateChange,
        reloadFromServer,
        refreshProjectFiles,
        saveConfig,
        testApiConnection,
        selectPreset,
        saveCurrentToActivePreset,
        createPreset,
        updatePresetMeta,
        deletePreset,
        swapDimensions,
        resetPresets,
        importLegacyFromProject,
        generateImage,
        cancelGeneration,
        saveLastResultManually,
        appendLastResultToMarkdown,
        addCharacterToScene,
        removeCharacterFromScene,
        setCharacterCenter,
        loadHistoryItem,
        ensureHistoryThumb,
        loadHistoryThumbs,
        deleteHistoryOne,
        clearAllHistory,
        suggestTags: (query: string, limit?: number, artistOnly?: boolean) => bridge.suggestTags(query, limit, artistOnly),
        validateTags: validateTagsCached,
        dispose: () => {
            if (activeAbortController) {
                activeAbortController.abort();
                activeAbortController = null;
            }
            revokeBatchResults();
            revokeAllThumbs();
        },
        exportJsonString: (includeApiKey = false) => {
            const normalized = normalizeStudioBundle(bundle.value);
            if (!includeApiKey) {
                normalized.api = {...normalized.api, apiKey: ""};
            }
            return JSON.stringify(normalized, null, 2);
        },
        importJsonString: (raw: string) => {
            try {
                const parsed = JSON.parse(raw) as Partial<StudioBundle>;
                if (!parsed || typeof parsed !== "object" || !parsed.api || !parsed.prompts || !Array.isArray(parsed.characters)) {
                    errorMessage.value = "JSON 格式不完整，需要包含 api、prompts、characters 字段";
                    return false;
                }
                const incomingKey = typeof parsed.api.apiKey === "string" && parsed.api.apiKey.trim()
                    ? parsed.api.apiKey
                    : bundle.value.api.apiKey;
                const next = normalizeStudioBundle({
                    api: {
                        endpoint: String(parsed.api.endpoint ?? bundle.value.api.endpoint),
                        apiKey: incomingKey,
                    },
                    defaults: {
                        ...bundle.value.defaults,
                        ...(parsed.defaults ?? {}),
                    },
                    prompts: {
                        artistPrefix: String(parsed.prompts.artistPrefix ?? bundle.value.prompts.artistPrefix),
                        globalNegative: String(parsed.prompts.globalNegative ?? bundle.value.prompts.globalNegative),
                    },
                    characters: parsed.characters,
                    activePresetId: parsed.activePresetId,
                    presets: Array.isArray(parsed.presets) ? parsed.presets : undefined,
                });
                bundle.value = next;
                syncDefaultsFromBundle(next);
                statusMessage.value = "已导入 JSON 配置与角色包（请点保存；若导出包未含密钥已自动保留本机密钥）";
                return true;
            } catch (e) {
                errorMessage.value = "JSON 解析失败：" + (e instanceof Error ? e.message : String(e));
                return false;
            }
        },
    };
}

export type StudioStore = ReturnType<typeof createStudioStore>;
