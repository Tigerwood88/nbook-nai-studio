import {Type} from "typebox";
import type {Static} from "typebox";

import {diagnosticsKey, eventSource, provideRemote} from "@notnotype/nb-plugin-sdk";
import {agentTool, TOOLS_POINT} from "@notnotype/nb-plugin-sdk/agent";
import type {AgentToolImplementation} from "@notnotype/nb-plugin-sdk/agent";
import {workspaceFilesKey} from "@notnotype/nb-plugin-sdk/files";
import {defineRecord, storageKey} from "@notnotype/nb-plugin-sdk/storage";
import type {RecordHandle} from "@notnotype/nb-plugin-sdk/storage";

import {
    HistoryEntrySchema,
    LegacyStudioBundleSchema,
    plugin,
    StudioBundleSchema,
    studioServerContract,
} from "../shared/contracts";
import type {
    CharCenter,
    CharacterPreset,
    ConnectionTestResult,
    GenerateInput,
    GenerateOutput,
    HistoryEntry,
    LegacyStudioBundle,
    OutfitPreset,
    SelectedCharacter,
    StateChangedPayload,
    StudioBundle,
} from "../shared/contracts";
import {DEFAULT_STUDIO_BUNDLE} from "../shared/default-presets";
import {applyPresetSelection, cloneStudioData, normalizeStudioBundle} from "../shared/prompt-builder";
import {resolvePresetDimensions, snapDimension64} from "../shared/size-presets";
import {suggestDanbooruTags, validateDanbooruTags} from "./danbooru-dict";
import {
    assemblePrompts,
    buildNovelAiPayload,
    deriveSubscriptionEndpoint,
    friendlyApiError,
    normalizeEndpoint,
} from "./novelai";
import {extractPngBytes} from "./zip";

const PROJECT_SCHEME = "project:" + "//";
const USER_SCHEME = "user:" + "//";
const CACHE_DIR = "nai-studio-cache";

const LIST_PRESETS_TOOL_ID = `${plugin.id}.list-presets`;
const SAVE_CHARACTER_TOOL_ID = `${plugin.id}.save-character`;
const GENERATE_TOOL_ID = `${plugin.id}.generate`;

const HistoryRecordSchema = Type.Object({
    items: Type.Array(HistoryEntrySchema),
}, {additionalProperties: false});

type HistoryRecord = Static<typeof HistoryRecordSchema>;

const studioRecord = defineRecord({
    key: "studio",
    scope: "user",
    locality: "shared",
    version: 1,
    schema: StudioBundleSchema,
    maxBytes: 1024 * 1024,
});

const legacyBundleRecord = defineRecord({
    key: "bundle",
    scope: "user",
    locality: "shared",
    version: 1,
    schema: LegacyStudioBundleSchema,
    maxBytes: 1024 * 1024,
});

const historyRecord = defineRecord({
    key: "history",
    scope: "user",
    locality: "shared",
    version: 1,
    schema: HistoryRecordSchema,
    maxBytes: 1024 * 1024,
});

const MAX_HISTORY = 20;
const MAX_MEMORY_PNG = 10;

interface NodeBufferLike {
    from(input: Uint8Array): {toString(encoding: "base64"): string};
}

function getRuntimeBuffer(): NodeBufferLike | undefined {
    const g = globalThis as {Buffer?: NodeBufferLike};
    return g.Buffer;
}

const listPresetsTool = agentTool(LIST_PRESETS_TOOL_ID, {
    providerName: "nai_list_presets",
    description: "List NovelAI Studio character presets (id, Chinese/English names, outfits) and current default generation settings (model, sampler, sizePreset, steps, scale, varietyPlus, ucPreset, whether API key and artist/negative prefixes are configured).",
    parameters: {
        type: "object",
        properties: {
            character: {
                type: "string",
                description: "Optional character id, Chinese name, or English name filter to include full traits and outfit tags.",
            },
        },
        additionalProperties: false,
    },
    version: "1",
    concurrency: "shared",
    effect: "read",
    group: "nai.studio",
    defaultForAll: true,
    returns: {
        type: "object",
        properties: {
            hasApiKey: {type: "boolean"},
            endpoint: {type: "string"},
            hasArtistPrefix: {type: "boolean"},
            hasGlobalNegative: {type: "boolean"},
            activePresetId: {type: "string"},
            presets: {
                type: "array",
                items: {
                    type: "object",
                    properties: {
                        id: {type: "string"},
                        name: {type: "string"},
                        model: {type: "string"},
                        sizePreset: {type: "string"},
                        steps: {type: "integer"},
                        scale: {type: "number"},
                    },
                    required: ["id", "name", "model", "sizePreset", "steps", "scale"],
                },
            },
            defaults: {
                type: "object",
                properties: {
                    model: {type: "string"},
                    sampler: {type: "string"},
                    noiseSchedule: {type: "string"},
                    steps: {type: "integer"},
                    scale: {type: "number"},
                    cfgRescale: {type: "number"},
                    sizePreset: {type: "string"},
                    qualityToggle: {type: "boolean"},
                    autoSaveToProject: {type: "boolean"},
                    ucPreset: {type: "integer"},
                    varietyPlus: {type: "boolean"},
                },
                required: ["model", "sampler", "noiseSchedule", "steps", "scale", "cfgRescale", "sizePreset", "qualityToggle", "autoSaveToProject"],
            },
            characters: {
                type: "array",
                items: {
                    type: "object",
                    properties: {
                        id: {type: "string"},
                        cnName: {type: "string"},
                        enName: {type: "string"},
                        traits: {type: "string"},
                        negativePrompt: {type: "string"},
                        outfits: {
                            type: "array",
                            items: {
                                type: "object",
                                properties: {
                                    index: {type: "integer"},
                                    name: {type: "string"},
                                    tags: {type: "string"},
                                },
                                required: ["index", "name"],
                            },
                        },
                    },
                    required: ["id", "cnName", "enName", "outfits"],
                },
            },
        },
        required: ["hasApiKey", "endpoint", "hasArtistPrefix", "hasGlobalNegative", "defaults", "characters"],
    },
});

const saveCharacterTool = agentTool(SAVE_CHARACTER_TOOL_ID, {
    providerName: "nai_save_character",
    description: "Create or update a character visual preset (traits, negativePrompt, outfits) in NovelAI Studio so it is saved for both the Studio UI panel and nai_generate.",
    parameters: {
        type: "object",
        properties: {
            id: {type: "string", minLength: 1, description: "Character preset id (e.g. 'alice', 'hero')."},
            cnName: {type: "string", description: "Chinese display name (e.g. '爱丽丝')."},
            enName: {type: "string", description: "English display name (e.g. 'Alice')."},
            traits: {type: "string", description: "Core visual DNA tags (appearance, hair, eyes, ears, tail, body)."},
            negativePrompt: {type: "string", description: "Optional character-specific negative tags."},
            outfits: {
                type: "array",
                description: "Optional list of outfit presets; if omitted when updating an existing character, existing outfits are preserved.",
                items: {
                    type: "object",
                    properties: {
                        name: {type: "string"},
                        tags: {type: "string"},
                    },
                    required: ["name", "tags"],
                    additionalProperties: false,
                },
            },
        },
        required: ["id", "cnName", "traits"],
        additionalProperties: false,
    },
    version: "1",
    concurrency: "exclusive",
    effect: "write",
    group: "nai.studio",
    defaultForAll: true,
    returns: {
        type: "object",
        properties: {
            action: {type: "string"},
            id: {type: "string"},
            cnName: {type: "string"},
            outfitCount: {type: "integer"},
        },
        required: ["action", "id", "cnName", "outfitCount"],
    },
});

const generateTool = agentTool(GENERATE_TOOL_ID, {
    providerName: "nai_generate",
    description: "Generate an image via NovelAI Studio using the saved API key, artist prefix, global negative prompt, and optional character/outfit presets. Saves the PNG directly into the current project's illustrations folder (插图/) when saveToProject is true, logs it to Studio history, and returns the image preview and file path.",
    parameters: {
        type: "object",
        properties: {
            preset: {
                type: "string",
                description: "Optional preset profile id or name from nai_list_presets to use for model, size, sampler, artistPrefix, and globalNegative.",
            },
            scenePrompt: {
                type: "string",
                description: "Scene, pose, expression, lighting, camera framing, background, and any custom outfit or appearance tags.",
            },
            sceneNegative: {
                type: "string",
                description: "Optional extra negative prompt tags for this generation.",
            },
            characters: {
                type: "array",
                description: "Optional characters to include. On V4/V4.5/V5 models, each item is isolated into its own NovelAI char_captions slot so multiple characters do not bleed traits or colors.",
                items: {
                    type: "object",
                    properties: {
                        id: {type: "string", description: "Character preset id, Chinese/English name, or '__custom__' for an ad-hoc character slot using prompt."},
                        outfitIndex: {type: ["integer", "null"], description: "Optional outfit index from nai_list_presets."},
                        outfitName: {type: "string", description: "Optional outfit name if outfitIndex is not specified."},
                        prompt: {type: "string", description: "Optional character-specific action, expression, temporary outfit, or pose tags isolated to this character slot."},
                        negative: {type: "string", description: "Optional character-specific extra negative prompt tags."},
                        position: {type: "string", description: "Optional spatial position preset: 'left', 'left-center', 'center', 'right-center', 'right', or grid 'A1'..'E5'."},
                        center: {
                            type: ["object", "null"],
                            properties: {
                                x: {type: "number", minimum: 0, maximum: 1},
                                y: {type: "number", minimum: 0, maximum: 1},
                            },
                            required: ["x", "y"],
                            additionalProperties: false,
                            description: "Optional normalized coordinates (0..1) overriding position.",
                        },
                    },
                    required: ["id"],
                    additionalProperties: false,
                },
            },
            useCharacterPrompts: {
                type: "boolean",
                description: "Use NovelAI V4/V4.5/V5 native per-character char_captions isolation. Defaults to true.",
            },
            fileName: {
                type: "string",
                description: "Optional PNG file name under the project's 插图/ directory (e.g. 'scene-01' or 'scene-01.png'). Defaults to <filePrefix>-<timestamp>-<seed>.png.",
            },
            filePrefix: {
                type: "string",
                description: "Filename prefix when fileName is omitted. Defaults to 'nai'.",
            },
            saveToProject: {
                type: "boolean",
                description: "Whether to write the generated PNG into the project's 插图/ directory. Defaults to true.",
            },
            width: {type: "integer", minimum: 64, maximum: 2048, description: "Image width, automatically snapped to a multiple of 64 (default from Studio sizePreset, e.g. 832)."},
            height: {type: "integer", minimum: 64, maximum: 2048, description: "Image height, automatically snapped to a multiple of 64 (default from Studio sizePreset, e.g. 1216)."},
            model: {type: "string", description: "NovelAI model id (default from Studio defaults)."},
            sampler: {type: "string", description: "Sampler (default from Studio defaults)."},
            noiseSchedule: {type: "string", description: "Noise schedule (default from Studio defaults)."},
            steps: {type: "integer", minimum: 1, maximum: 50, description: "Sampling steps (default from Studio defaults)."},
            scale: {type: "number", minimum: 0, maximum: 20, description: "Prompt guidance / CFG scale (default from Studio defaults)."},
            cfgRescale: {type: "number", minimum: 0, maximum: 1, description: "CFG rescale (default from Studio defaults)."},
            seed: {type: ["integer", "null"], minimum: 0, description: "Optional fixed seed; random if omitted or null."},
            useArtistPrefix: {type: "boolean", description: "Prepend Studio artistPrefix. Defaults to true."},
            useGlobalNegative: {type: "boolean", description: "Prepend Studio globalNegative. Defaults to true."},
            qualityToggle: {type: "boolean", description: "NovelAI built-in quality tags toggle (default from Studio defaults)."},
            ucPreset: {type: "integer", minimum: 0, maximum: 4, description: "NovelAI UC preset (0=Heavy, 1=Light, 2=Furry Focus, 3=Human Focus, 4=None)."},
            varietyPlus: {type: "boolean", description: "Enable NovelAI Variety+ (skip_cfg_above_sigma=58 on V4.5/V5, 19 on V4) for richer lighting and composition."},
        },
        required: ["scenePrompt"],
        additionalProperties: false,
    },
    version: "1",
    concurrency: "exclusive",
    effect: "write",
    group: "nai.studio",
    defaultForAll: true,
    returns: {
        type: "object",
        properties: {
            historyId: {type: "string"},
            seed: {type: "integer"},
            width: {type: "integer"},
            height: {type: "integer"},
            model: {type: "string"},
            savedAddress: {type: ["string", "null"]},
            relativePath: {type: ["string", "null"]},
            finalPositive: {type: "string"},
            finalNegative: {type: "string"},
        },
        required: ["historyId", "seed", "width", "height", "model", "savedAddress", "relativePath", "finalPositive", "finalNegative"],
    },
});

function randomSeed(): number {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return (arr[0]! % 2_147_483_646) + 1;
}

function bytesToBase64(bytes: Uint8Array): string {
    const Buf = getRuntimeBuffer();
    if (Buf) {
        return Buf.from(bytes).toString("base64");
    }
    let bin = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        const sub = bytes.subarray(i, i + chunk);
        bin += String.fromCharCode(...sub);
    }
    return btoa(bin);
}

function joinClean(parts: ReadonlyArray<string>): string {
    return parts.map((p) => p.trim().replace(/^,+|,+$/g, "").trim()).filter(Boolean).join(", ");
}

function convertLegacyBundle(legacy: LegacyStudioBundle): StudioBundle {
    return normalizeStudioBundle({
        api: legacy.api,
        defaults: legacy.defaults,
        prompts: legacy.prompts,
        characters: legacy.characters.map((c) => ({
            id: c.id,
            cnName: c.cnName,
            enName: c.enName,
            traits: joinClean([c.triggerWords, c.profileTraits]),
            negativePrompt: c.negativePrompt,
            outfits: c.outfits.map((o) => ({
                name: o.cnName || o.enName || "服装",
                tags: joinClean([o.upper, o.lower]),
            })),
        })),
    });
}

function clampUnit(n: number): number {
    return Math.min(1, Math.max(0, Math.round(n * 100) / 100));
}

function resolveCharacterCenter(raw: {
    position?: unknown;
    center?: unknown;
}): CharCenter | null {
    if (raw.center && typeof raw.center === "object") {
        const c = raw.center as {x?: unknown; y?: unknown};
        if (typeof c.x === "number" && typeof c.y === "number" && Number.isFinite(c.x) && Number.isFinite(c.y)) {
            return {x: clampUnit(c.x), y: clampUnit(c.y)};
        }
    }
    if (typeof raw.position === "string" && raw.position.trim()) {
        const pos = raw.position.trim().toLowerCase();
        const named: Record<string, CharCenter> = {
            "left": {x: 0.25, y: 0.5},
            "left-center": {x: 0.35, y: 0.5},
            "leftcenter": {x: 0.35, y: 0.5},
            "center": {x: 0.5, y: 0.5},
            "right-center": {x: 0.65, y: 0.5},
            "rightcenter": {x: 0.65, y: 0.5},
            "right": {x: 0.75, y: 0.5},
            "top-left": {x: 0.25, y: 0.3},
            "top-right": {x: 0.75, y: 0.3},
            "top": {x: 0.5, y: 0.25},
            "top-center": {x: 0.5, y: 0.25},
            "bottom": {x: 0.5, y: 0.75},
            "bottom-center": {x: 0.5, y: 0.75},
            "bottom-left": {x: 0.25, y: 0.75},
            "bottom-right": {x: 0.75, y: 0.75},
        };
        if (named[pos]) return named[pos]!;
        const grid = /^([a-e])([1-5])$/i.exec(pos);
        if (grid) {
            const col = grid[1]!.toUpperCase().charCodeAt(0) - "C".charCodeAt(0);
            const row = Number(grid[2]!) - 3;
            return {x: clampUnit(0.5 + 0.2 * col), y: clampUnit(0.5 + 0.2 * row)};
        }
    }
    return null;
}

function findCharacter(bundle: StudioBundle, query: string): CharacterPreset | undefined {
    const trimmed = query.trim();
    const lower = trimmed.toLowerCase();
    return bundle.characters.find((c) => c.id === trimmed || c.cnName === trimmed || c.enName.toLowerCase() === lower);
}

function findCharactersFuzzy(bundle: StudioBundle, query: string): CharacterPreset[] {
    const lower = query.trim().toLowerCase();
    if (!lower) return [];
    return bundle.characters.filter(
        (c) => c.id.toLowerCase().includes(lower)
            || c.cnName.toLowerCase().includes(lower)
            || c.enName.toLowerCase().includes(lower),
    );
}

async function readOrInitBundle(
    handle: RecordHandle<StudioBundle>,
    legacyHandle: RecordHandle<LegacyStudioBundle> | null,
): Promise<{ok: true; value: StudioBundle; revision: string | null; damaged: boolean} | {ok: false; message: string}> {
    const snap = await handle.read();
    if (snap.status === "ok") {
        return {ok: true, value: normalizeStudioBundle(snap.value), revision: snap.revision, damaged: false};
    }
    if (snap.status === "missing") {
        let seedValue: StudioBundle = normalizeStudioBundle(DEFAULT_STUDIO_BUNDLE);
        if (legacyHandle !== null) {
            const leg = await legacyHandle.read();
            if (leg.status === "ok") {
                seedValue = convertLegacyBundle(leg.value);
            }
        }
        const saved = await handle.save(seedValue, {expect: snap.revision});
        if (saved.ok) {
            return {ok: true, value: seedValue, revision: saved.revision, damaged: false};
        }
        const again = await handle.read();
        if (again.status === "ok") return {ok: true, value: normalizeStudioBundle(again.value), revision: again.revision, damaged: false};
        return {ok: false, message: saved.code + ": " + saved.detail};
    }
    if (snap.status === "corrupt" || snap.status === "unsupported-version") {
        return {ok: true, value: normalizeStudioBundle(DEFAULT_STUDIO_BUNDLE), revision: snap.revision, damaged: true};
    }
    return {ok: false, message: (snap.status === "error" ? snap.code : snap.status) + ": " + snap.detail};
}

async function readHistory(handle: RecordHandle<HistoryRecord>): Promise<{ok: true; value: HistoryRecord; revision: string | null; damaged: boolean} | {ok: false; message: string}> {
    const snap = await handle.read();
    if (snap.status === "ok") return {ok: true, value: snap.value, revision: snap.revision, damaged: false};
    if (snap.status === "missing") return {ok: true, value: {items: []}, revision: snap.revision, damaged: false};
    if (snap.status === "corrupt" || snap.status === "unsupported-version") return {ok: true, value: {items: []}, revision: snap.revision, damaged: true};
    return {ok: false, message: (snap.status === "error" ? snap.code : snap.status) + ": " + snap.detail};
}

function sanitizeFileName(raw: string): string {
    const cleaned = raw.trim().replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "");
    return cleaned || "nai";
}

function sanitizeId(raw: string): string {
    return raw.replace(/[^a-zA-Z0-9_-]/g, "");
}

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
        };
        signal.addEventListener("abort", onAbort, {once: true});
    });
}

function isRetryableStatus(status: number): boolean {
    return status === 429 || status === 502 || status === 503 || status === 504 || status === 524;
}

export const serverPlugin = plugin.definition([
    plugin.entry({
        location: "server",
        activationEvents: [
            "onStartup",
            listPresetsTool.activationEvent,
            saveCharacterTool.activationEvent,
            generateTool.activationEvent,
        ],
        dependencies: [{key: storageKey}, {key: diagnosticsKey}, {key: workspaceFilesKey}],
        remoteProvides: [studioServerContract],
        rawContributions: [
            listPresetsTool.contribution,
            saveCharacterTool.contribution,
            generateTool.contribution,
        ],
        activate: async (context) => {
            const storage = context.services.require(storageKey);
            const diagnostics = context.services.require(diagnosticsKey);
            const files = context.services.require(workspaceFilesKey);

            // Event source shared across all browser subscribers for real-time sync
            const stateChanged = eventSource<StateChangedPayload>();
            const emitStateChange = (kind: StateChangedPayload["kind"]) => {
                stateChanged.emit({kind, updatedAt: new Date().toISOString()});
            };

            // In-memory LRU cache of recently generated PNGs + disk persistence in user cache dir
            const pngCache = new Map<string, Uint8Array>();
            const putPngCache = (id: string, bytes: Uint8Array) => {
                pngCache.delete(id);
                pngCache.set(id, bytes);
                while (pngCache.size > MAX_MEMORY_PNG) {
                    const oldest = pngCache.keys().next().value;
                    if (oldest === undefined) break;
                    pngCache.delete(oldest);
                }
            };

            const deleteCacheIds = async (ids: ReadonlyArray<string>): Promise<void> => {
                if (ids.length === 0) return;
                const items: Array<{address: string}> = [];
                for (const rawId of ids) {
                    const safe = sanitizeId(rawId);
                    if (!safe) continue;
                    pngCache.delete(safe);
                    items.push({address: USER_SCHEME + CACHE_DIR + "/" + safe + ".png"});
                }
                if (items.length === 0) return;
                try {
                    await files.delete(items);
                } catch {
                    // best effort
                }
            };

            const openedStudio = await storage.open(studioRecord);
            if (!openedStudio.ok) throw new Error("Cannot open nai.studio record: " + openedStudio.code);
            const bundleHandle = openedStudio.handle;

            const openedLegacy = await storage.open(legacyBundleRecord);
            const legacyHandle = openedLegacy.ok ? openedLegacy.handle : null;

            const openedHistory = await storage.open(historyRecord);
            if (!openedHistory.ok) throw new Error("Cannot open nai.studio history record: " + openedHistory.code);
            const historyHandle = openedHistory.handle;

            // Sweep orphan PNGs left over from previous versions on startup
            void (async () => {
                try {
                    const h = await readHistory(historyHandle);
                    if (!h.ok) return;
                    const liveIds = new Set(h.value.items.map((item) => sanitizeId(item.id)));
                    const listed = await files.list(USER_SCHEME + CACHE_DIR, {signal: context.signal});
                    if (!listed.ok || ("kind" in listed.value && listed.value.kind === "virtual")) return;
                    const stale: Array<{address: string}> = [];
                    for (const entry of listed.value.entries) {
                        if (!("kind" in entry) || entry.kind !== "file") continue;
                        if (!entry.name.toLowerCase().endsWith(".png")) continue;
                        const stem = entry.name.slice(0, -4);
                        if (!liveIds.has(stem)) {
                            stale.push({address: USER_SCHEME + CACHE_DIR + "/" + entry.name});
                        }
                    }
                    if (stale.length > 0) {
                        await files.delete(stale, {signal: context.signal});
                        diagnostics.record({
                            level: "info",
                            event: "nai.studio.cache-swept",
                            message: "Cleaned orphan PNG cache files: " + String(stale.length),
                            data: {removed: stale.length},
                            source: {plugin: plugin.id, entry: "server"},
                        });
                    }
                } catch {
                    // best effort startup cleanup
                }
            })();

            const saveBundleSafe = async (rawNext: StudioBundle): Promise<{ok: true} | {ok: false; message: string}> => {
                const next = normalizeStudioBundle(rawNext);
                for (let attempt = 0; attempt < 3; attempt += 1) {
                    const current = await readOrInitBundle(bundleHandle, legacyHandle);
                    if (!current.ok) return current;
                    const res = current.damaged
                        ? await bundleHandle.reset(next, {expect: current.revision})
                        : await bundleHandle.save(next, {expect: current.revision});
                    if (res.ok) {
                        emitStateChange("bundle");
                        return {ok: true};
                    }
                    if (res.code !== "conflict") return {ok: false, message: res.code + ": " + res.detail};
                }
                return {ok: false, message: "Concurrent modification conflict"};
            };

            const appendHistory = async (entry: HistoryEntry): Promise<void> => {
                for (let attempt = 0; attempt < 3; attempt += 1) {
                    const current = await readHistory(historyHandle);
                    if (!current.ok) return;
                    const combined = [entry, ...current.value.items];
                    const kept = combined.slice(0, MAX_HISTORY);
                    const evicted = combined.slice(MAX_HISTORY);
                    const next: HistoryRecord = {items: kept};
                    const res = current.damaged
                        ? await historyHandle.reset(next, {expect: current.revision})
                        : await historyHandle.save(next, {expect: current.revision});
                    if (res.ok) {
                        if (evicted.length > 0) {
                            void deleteCacheIds(evicted.map((e) => e.id));
                        }
                        emitStateChange("history");
                        return;
                    }
                    if (res.code !== "conflict") return;
                }
            };

            const markHistorySaved = async (historyId: string, fileName: string): Promise<boolean> => {
                for (let attempt = 0; attempt < 3; attempt += 1) {
                    const current = await readHistory(historyHandle);
                    if (!current.ok) return false;
                    const next: HistoryRecord = {
                        items: current.value.items.map((item) => item.id === historyId ? {...item, savedFileName: fileName} : item),
                    };
                    const res = current.damaged
                        ? await historyHandle.reset(next, {expect: current.revision})
                        : await historyHandle.save(next, {expect: current.revision});
                    if (res.ok) {
                        emitStateChange("history");
                        return true;
                    }
                    if (res.code !== "conflict") return false;
                }
                return false;
            };

            const deleteHistoryOne = async (historyId: string): Promise<{ok: true} | {ok: false; message: string}> => {
                for (let attempt = 0; attempt < 3; attempt += 1) {
                    const current = await readHistory(historyHandle);
                    if (!current.ok) return {ok: false, message: current.message};
                    const nextItems = current.value.items.filter((item) => item.id !== historyId);
                    const res = current.damaged
                        ? await historyHandle.reset({items: nextItems}, {expect: current.revision})
                        : await historyHandle.save({items: nextItems}, {expect: current.revision});
                    if (res.ok) {
                        void deleteCacheIds([historyId]);
                        emitStateChange("history");
                        return {ok: true};
                    }
                    if (res.code !== "conflict") return {ok: false, message: res.code + ": " + res.detail};
                }
                return {ok: false, message: "Concurrent modification conflict"};
            };

            const runConnectionTest = async (
                overrideEndpoint?: string,
                overrideApiKey?: string,
                signal?: AbortSignal,
            ): Promise<{ok: true; result: ConnectionTestResult} | {ok: false; code: "missing-config" | "storage-failed"; message: string}> => {
                const current = await readOrInitBundle(bundleHandle, legacyHandle);
                if (!current.ok) return {ok: false, code: "storage-failed", message: current.message};
                const rawEndpoint = typeof overrideEndpoint === "string" && overrideEndpoint.trim()
                    ? overrideEndpoint.trim()
                    : current.value.api.endpoint;
                const apiKey = typeof overrideApiKey === "string" && overrideApiKey.trim()
                    ? overrideApiKey.trim()
                    : current.value.api.apiKey.trim();

                if (!apiKey) {
                    return {ok: false, code: "missing-config", message: "请先填写 NovelAI API Key 再测试连接"};
                }

                const subUrl = deriveSubscriptionEndpoint(rawEndpoint);
                const timeoutSignal = AbortSignal.timeout(15_000);
                const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

                try {
                    const res = await fetch(subUrl, {
                        method: "GET",
                        headers: {
                            "Authorization": "Bearer " + apiKey,
                            "Accept": "application/json",
                        },
                        signal: combined,
                    });
                    if (!res.ok) {
                        const body = await res.text().catch(() => "");
                        return {
                            ok: true,
                            result: {
                                connected: false,
                                status: res.status,
                                message: friendlyApiError(res.status, body, res.statusText),
                            },
                        };
                    }
                    const data = await res.json().catch(() => null) as {
                        tier?: number;
                        trainingStepsLeft?: {
                            fixedTrainingStepsLeft?: number;
                            purchasedTrainingSteps?: number;
                        };
                    } | null;

                    const fixedAnlas = typeof data?.trainingStepsLeft?.fixedTrainingStepsLeft === "number"
                        ? data.trainingStepsLeft.fixedTrainingStepsLeft
                        : undefined;
                    const purchasedAnlas = typeof data?.trainingStepsLeft?.purchasedTrainingSteps === "number"
                        ? data.trainingStepsLeft.purchasedTrainingSteps
                        : undefined;
                    const totalAnlas = fixedAnlas !== undefined || purchasedAnlas !== undefined
                        ? (fixedAnlas ?? 0) + (purchasedAnlas ?? 0)
                        : undefined;
                    const tier = typeof data?.tier === "number" ? data.tier : undefined;

                    const tierName = tier === 3 ? "Opus" : tier === 2 ? "Scroll" : tier === 1 ? "Tablet" : tier === 0 ? "Free" : undefined;
                    const parts = ["连接成功"];
                    if (tierName) parts.push(`订阅档位：${tierName}`);
                    if (totalAnlas !== undefined) {
                        parts.push(`剩余 Anlas：${String(totalAnlas)}（订阅 ${String(fixedAnlas ?? 0)} + 购买 ${String(purchasedAnlas ?? 0)}）`);
                    }

                    return {
                        ok: true,
                        result: {
                            connected: true,
                            status: res.status,
                            message: parts.join(" · "),
                            ...(tier !== undefined ? {tier} : {}),
                            ...(totalAnlas !== undefined ? {anlas: totalAnlas} : {}),
                            ...(fixedAnlas !== undefined ? {fixedAnlas} : {}),
                            ...(purchasedAnlas !== undefined ? {purchasedAnlas} : {}),
                        },
                    };
                } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    return {
                        ok: true,
                        result: {
                            connected: false,
                            status: 0,
                            message: "无法访问订阅接口（" + subUrl + "）：" + msg,
                        },
                    };
                }
            };

            const runGeneration = async (
                input: GenerateInput,
                signal: AbortSignal,
                overrideBundle?: StudioBundle,
            ): Promise<
                | {ok: true; output: GenerateOutput; pngBytes: Uint8Array}
                | {ok: false; code: "missing-config" | "api-error" | "invalid-image" | "storage-failed"; message: string}
            > => {
                let bundle: StudioBundle;
                if (overrideBundle) {
                    bundle = overrideBundle;
                } else {
                    const current = await readOrInitBundle(bundleHandle, legacyHandle);
                    if (!current.ok) return {ok: false, code: "storage-failed", message: current.message};
                    bundle = current.value;
                }
                const apiKey = bundle.api.apiKey.trim();
                const endpoint = normalizeEndpoint(bundle.api.endpoint);
                if (!apiKey) {
                    return {ok: false, code: "missing-config", message: "请先在「预设与密钥」页填写 NovelAI 密钥（API Key）并保存"};
                }

                const snappedInput: GenerateInput = {
                    ...input,
                    width: snapDimension64(input.width, 832),
                    height: snapDimension64(input.height, 1216),
                };

                const seed = snappedInput.seed !== null ? snappedInput.seed : randomSeed();
                const assembled = assemblePrompts(bundle, snappedInput);
                const {finalPositive, finalNegative} = assembled;
                const payload = buildNovelAiPayload(snappedInput, assembled, seed);
                const payloadBody = JSON.stringify(payload);

                let response: Response | null = null;
                let lastErrMessage = "";
                const maxAttempts = 3;

                for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
                    if (signal.aborted) {
                        return {ok: false, code: "api-error", message: "已取消生图"};
                    }
                    const timeoutSignal = AbortSignal.timeout(95_000);
                    const combinedSignal = AbortSignal.any([signal, timeoutSignal]);

                    try {
                        response = await fetch(endpoint, {
                            method: "POST",
                            headers: {
                                "Authorization": "Bearer " + apiKey,
                                "Content-Type": "application/json",
                                "Accept": "application/x-zip-compressed, application/zip, image/png, */*",
                            },
                            body: payloadBody,
                            signal: combinedSignal,
                        });
                    } catch (error) {
                        if (signal.aborted) {
                            return {ok: false, code: "api-error", message: "已取消生图"};
                        }
                        const msg = error instanceof Error ? error.message : String(error);
                        lastErrMessage = "请求失败：" + msg;
                        diagnostics.record({
                            level: "warn",
                            event: "nai.studio.request-failed",
                            message: "NovelAI HTTP request failed (attempt " + String(attempt) + ")",
                            data: {endpoint, attempt, message: msg},
                            source: {plugin: plugin.id, entry: "server"},
                        });
                        if (attempt < maxAttempts) {
                            try {
                                await sleepWithSignal(1500 * attempt, signal);
                                continue;
                            } catch {
                                return {ok: false, code: "api-error", message: "已取消生图"};
                            }
                        }
                        return {ok: false, code: "api-error", message: lastErrMessage};
                    }

                    if (response.ok) {
                        break;
                    }

                    const errBody = await response.text().catch(() => "");
                    lastErrMessage = friendlyApiError(response.status, errBody, response.statusText);
                    diagnostics.record({
                        level: "warn",
                        event: "nai.studio.api-status",
                        message: "NovelAI HTTP " + String(response.status) + " (attempt " + String(attempt) + ")",
                        data: {status: response.status, attempt, body: errBody.slice(0, 300)},
                        source: {plugin: plugin.id, entry: "server"},
                    });

                    if (isRetryableStatus(response.status) && attempt < maxAttempts) {
                        try {
                            await sleepWithSignal(1500 * attempt, signal);
                            response = null;
                            continue;
                        } catch {
                            return {ok: false, code: "api-error", message: "已取消生图"};
                        }
                    }

                    return {ok: false, code: "api-error", message: lastErrMessage};
                }

                if (!response || !response.ok) {
                    return {ok: false, code: "api-error", message: lastErrMessage || "NovelAI 请求失败"};
                }

                const rawBytes = new Uint8Array(await response.arrayBuffer());
                const pngBytes = await extractPngBytes(rawBytes);
                if (pngBytes === null) {
                    return {ok: false, code: "invalid-image", message: "接口返回的数据既不是 PNG 也不是包含 PNG 的 ZIP 压缩包"};
                }

                const historyId = crypto.randomUUID();
                putPngCache(historyId, pngBytes);

                // Persist copy in user cache dir so chunks & zero-copy project saves survive memory eviction
                await files.stage(USER_SCHEME + CACHE_DIR + "/" + historyId + ".png", async (sink) => {
                    await sink.write(pngBytes);
                }, {expect: "any", createParents: true, signal});

                const prefix = sanitizeFileName(snappedInput.filePrefix);
                const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
                const suggestedFileName = prefix + "-" + stamp + "-" + String(seed) + ".png";

                await appendHistory({
                    id: historyId,
                    createdAt: new Date().toISOString(),
                    seed,
                    model: snappedInput.model,
                    width: snappedInput.width,
                    height: snappedInput.height,
                    scenePrompt: snappedInput.scenePrompt,
                    sceneNegative: snappedInput.sceneNegative,
                    finalPositive,
                    finalNegative,
                    savedFileName: null,
                    steps: snappedInput.steps,
                    scale: snappedInput.scale,
                    cfgRescale: snappedInput.cfgRescale,
                    sampler: snappedInput.sampler,
                    noiseSchedule: snappedInput.noiseSchedule,
                    qualityToggle: snappedInput.qualityToggle,
                    ucPreset: snappedInput.ucPreset ?? 0,
                    varietyPlus: Boolean(snappedInput.varietyPlus),
                    useArtistPrefix: snappedInput.useArtistPrefix,
                    useGlobalNegative: snappedInput.useGlobalNegative,
                    useCharacterPrompts: snappedInput.useCharacterPrompts !== false,
                    selectedCharacters: snappedInput.selectedCharacters,
                });

                return {
                    ok: true,
                    pngBytes,
                    output: {
                        historyId,
                        byteLength: pngBytes.byteLength,
                        seed,
                        width: snappedInput.width,
                        height: snappedInput.height,
                        model: snappedInput.model,
                        finalPositive,
                        finalNegative,
                        suggestedFileName,
                    },
                };
            };

            const listPresetsImpl: AgentToolImplementation = {
                create: () => ({
                    execute: async (args) => {
                        const current = await readOrInitBundle(bundleHandle, legacyHandle);
                        if (!current.ok) {
                            return {status: "error", code: "storage-failed", text: current.message};
                        }
                        const bundle = current.value;
                        const filter = typeof args.character === "string" ? args.character.trim() : "";
                        let list: CharacterPreset[];
                        let includeFullDetails = false;
                        let notFoundNote = "";

                        if (filter) {
                            const exact = findCharacter(bundle, filter);
                            if (exact) {
                                list = [exact];
                                includeFullDetails = true;
                            } else {
                                const fuzzy = findCharactersFuzzy(bundle, filter);
                                if (fuzzy.length > 0 && fuzzy.length <= 5) {
                                    list = fuzzy;
                                    includeFullDetails = true;
                                } else {
                                    list = [];
                                    const sampleNames = bundle.characters.slice(0, 12).map((c) => `${c.cnName}(${c.id})`).join("、");
                                    notFoundNote = `未找到匹配「${filter}」的角色预设。已有角色示例：${sampleNames}${bundle.characters.length > 12 ? " 等共 " + String(bundle.characters.length) + " 个" : ""}。`;
                                }
                            }
                        } else {
                            list = bundle.characters;
                        }

                        const characters = list.map((c) => ({
                            id: c.id,
                            cnName: c.cnName,
                            enName: c.enName,
                            ...(includeFullDetails ? {traits: c.traits, negativePrompt: c.negativePrompt} : {}),
                            outfits: c.outfits.map((o, index) => ({
                                index,
                                name: o.name,
                                ...(includeFullDetails ? {tags: o.tags} : {}),
                            })),
                        }));

                        const presetsSummary = (bundle.presets ?? []).map((p) => ({
                            id: p.id,
                            name: p.name,
                            model: p.defaults.model,
                            sizePreset: p.defaults.sizePreset,
                            steps: p.defaults.steps,
                            scale: p.defaults.scale,
                        }));

                        const details = {
                            hasApiKey: bundle.api.apiKey.trim().length > 0,
                            endpoint: normalizeEndpoint(bundle.api.endpoint),
                            hasArtistPrefix: bundle.prompts.artistPrefix.trim().length > 0,
                            hasGlobalNegative: bundle.prompts.globalNegative.trim().length > 0,
                            activePresetId: bundle.activePresetId ?? "default",
                            presets: presetsSummary,
                            defaults: bundle.defaults,
                            characters,
                        };

                        const lines = [
                            `NovelAI Studio 状态：API Key ${details.hasApiKey ? "已配置" : "未配置"}，当前预设「${presetsSummary.find((p) => p.id === details.activePresetId)?.name ?? "默认预设"}」，模型 ${bundle.defaults.model}，尺寸 ${bundle.defaults.sizePreset}，steps=${bundle.defaults.steps}，scale=${bundle.defaults.scale}，Variety+=${bundle.defaults.varietyPlus ? "开" : "关"}，ucPreset=${bundle.defaults.ucPreset ?? 0}`,
                            `可用配置预设（${presetsSummary.length} 套）：${presetsSummary.map((p) => `${p.name}(${p.id})`).join("、")}`,
                        ];

                        if (notFoundNote) {
                            lines.push(notFoundNote);
                        } else {
                            lines.push(`角色预设（${characters.length} 个）：`);
                            for (const c of characters) {
                                const outfitList = c.outfits.map((o) => `${o.index}:${o.name}`).join(" / ") || "无";
                                lines.push(`- ${c.id}（${c.cnName} / ${c.enName}）：服装 [${outfitList}]`);
                                if (includeFullDetails && "traits" in c && c.traits) {
                                    lines.push(`  traits: ${c.traits}`);
                                }
                                if (includeFullDetails && "negativePrompt" in c && c.negativePrompt) {
                                    lines.push(`  negative: ${c.negativePrompt}`);
                                }
                                if (includeFullDetails) {
                                    for (const o of c.outfits) {
                                        if ("tags" in o && o.tags) {
                                            lines.push(`  outfit[${o.index}] ${o.name}: ${o.tags}`);
                                        }
                                    }
                                }
                            }
                        }

                        return {text: lines.join("\n"), details};
                    },
                }),
            };

            const saveCharacterImpl: AgentToolImplementation = {
                create: () => ({
                    execute: async (args) => {
                        const current = await readOrInitBundle(bundleHandle, legacyHandle);
                        if (!current.ok) {
                            return {status: "error", code: "storage-failed", text: current.message};
                        }
                        const bundle = current.value;
                        const id = String(args.id).trim();
                        const cnName = String(args.cnName).trim();
                        const enName = typeof args.enName === "string" && args.enName.trim() ? args.enName.trim() : id;
                        const traits = String(args.traits).trim();
                        const negativePrompt = typeof args.negativePrompt === "string" ? args.negativePrompt.trim() : "";

                        const idx = bundle.characters.findIndex((c) => c.id === id || c.cnName === cnName);
                        const existing = idx >= 0 ? bundle.characters[idx] : undefined;

                        const outfits: OutfitPreset[] = Array.isArray(args.outfits)
                            ? (args.outfits as Array<{name: string; tags: string}>).map((o) => ({
                                name: String(o.name).trim(),
                                tags: String(o.tags).trim(),
                            }))
                            : existing
                                ? [...existing.outfits]
                                : [];

                        const nextChar: CharacterPreset = {
                            id,
                            cnName,
                            enName,
                            traits,
                            negativePrompt: typeof args.negativePrompt === "string" ? negativePrompt : (existing?.negativePrompt ?? ""),
                            outfits,
                        };

                        const nextChars = [...bundle.characters];
                        if (idx >= 0) {
                            nextChars[idx] = nextChar;
                        } else {
                            nextChars.push(nextChar);
                        }

                        const saved = await saveBundleSafe({...bundle, characters: nextChars});
                        if (!saved.ok) {
                            return {status: "error", code: "storage-failed", text: saved.message};
                        }

                        const action = idx >= 0 ? "updated" : "created";
                        return {
                            text: `已${action === "created" ? "新增" : "更新"}角色预设「${cnName}」（id: ${id}，含 ${outfits.length} 套服装）。`,
                            details: {action, id, cnName, outfitCount: outfits.length},
                        };
                    },
                }),
            };

            const generateImpl: AgentToolImplementation = {
                create: (_sessionCtx, services) => ({
                    execute: async (args, ctx) => {
                        const current = await readOrInitBundle(bundleHandle, legacyHandle);
                        if (!current.ok) {
                            return {status: "error", code: "storage-failed", text: current.message};
                        }
                        let bundle = current.value;
                        if (typeof args.preset === "string" && args.preset.trim()) {
                            const q = args.preset.trim().toLowerCase();
                            const matchedPreset = (bundle.presets ?? []).find((p) => p.id.toLowerCase() === q || p.name.trim().toLowerCase() === q);
                            if (!matchedPreset) {
                                return {
                                    status: "error",
                                    code: "unknown-preset",
                                    text: `未找到名为「${args.preset}」的配置预设。请先用 nai_list_presets 查看可用预设。`,
                                };
                            }
                            bundle = applyPresetSelection(bundle, matchedPreset.id);
                        }
                        const defaultSize = resolvePresetDimensions(
                            bundle.defaults.sizePreset,
                            bundle.defaults.customWidth,
                            bundle.defaults.customHeight,
                        );

                        const rawChars = Array.isArray(args.characters)
                            ? (args.characters as Array<{
                                id: string;
                                outfitIndex?: number | null;
                                outfitName?: string;
                                prompt?: string;
                                negative?: string;
                                position?: string;
                                center?: CharCenter | null;
                            }>)
                            : [];
                        const selectedCharacters: SelectedCharacter[] = [];
                        for (const raw of rawChars) {
                            const rawId = String(raw.id).trim();
                            const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : "";
                            const negative = typeof raw.negative === "string" ? raw.negative.trim() : "";
                            const center = resolveCharacterCenter(raw);

                            if (rawId === "__custom__" || rawId === "custom") {
                                selectedCharacters.push({
                                    id: "__custom__",
                                    outfitIndex: null,
                                    ...(prompt ? {prompt} : {}),
                                    ...(negative ? {negative} : {}),
                                    ...(center ? {center} : {}),
                                });
                                continue;
                            }

                            const ch = findCharacter(bundle, rawId);
                            if (!ch) {
                                return {
                                    status: "error",
                                    code: "unknown-character",
                                    text: `未找到角色预设「${rawId}」。请先用 nai_list_presets 查看可用预设，或使用 id: "__custom__" 并填写 prompt。`,
                                };
                            }
                            let outfitIndex: number | null = typeof raw.outfitIndex === "number" ? raw.outfitIndex : null;
                            if (outfitIndex === null && typeof raw.outfitName === "string" && raw.outfitName.trim()) {
                                const nameTarget = raw.outfitName.trim();
                                const foundIdx = ch.outfits.findIndex((o) => o.name === nameTarget);
                                if (foundIdx >= 0) outfitIndex = foundIdx;
                            }
                            selectedCharacters.push({
                                id: ch.id,
                                outfitIndex,
                                ...(prompt ? {prompt} : {}),
                                ...(negative ? {negative} : {}),
                                ...(center ? {center} : {}),
                            });
                        }

                        const genInput: GenerateInput = {
                            scenePrompt: String(args.scenePrompt ?? ""),
                            sceneNegative: typeof args.sceneNegative === "string" ? args.sceneNegative : "",
                            model: typeof args.model === "string" && args.model.trim() ? args.model.trim() : bundle.defaults.model,
                            width: typeof args.width === "number" ? snapDimension64(args.width, defaultSize.width) : defaultSize.width,
                            height: typeof args.height === "number" ? snapDimension64(args.height, defaultSize.height) : defaultSize.height,
                            steps: typeof args.steps === "number" ? Math.min(50, Math.max(1, Math.round(args.steps))) : bundle.defaults.steps,
                            scale: typeof args.scale === "number" ? Math.min(20, Math.max(0, args.scale)) : bundle.defaults.scale,
                            cfgRescale: typeof args.cfgRescale === "number" ? Math.min(1, Math.max(0, args.cfgRescale)) : bundle.defaults.cfgRescale,
                            sampler: typeof args.sampler === "string" && args.sampler.trim() ? args.sampler.trim() : bundle.defaults.sampler,
                            noiseSchedule: typeof args.noiseSchedule === "string" && args.noiseSchedule.trim() ? args.noiseSchedule.trim() : bundle.defaults.noiseSchedule,
                            seed: typeof args.seed === "number" ? Math.round(args.seed) : null,
                            useArtistPrefix: typeof args.useArtistPrefix === "boolean" ? args.useArtistPrefix : true,
                            useGlobalNegative: typeof args.useGlobalNegative === "boolean" ? args.useGlobalNegative : true,
                            qualityToggle: typeof args.qualityToggle === "boolean" ? args.qualityToggle : bundle.defaults.qualityToggle,
                            ucPreset: typeof args.ucPreset === "number" ? Math.min(4, Math.max(0, Math.round(args.ucPreset))) : (bundle.defaults.ucPreset ?? 0),
                            varietyPlus: typeof args.varietyPlus === "boolean" ? args.varietyPlus : Boolean(bundle.defaults.varietyPlus),
                            useCharacterPrompts: typeof args.useCharacterPrompts === "boolean" ? args.useCharacterPrompts : true,
                            selectedCharacters,
                            filePrefix: typeof args.filePrefix === "string" && args.filePrefix.trim() ? args.filePrefix.trim() : "nai",
                        };

                        const res = await runGeneration(genInput, ctx.signal, bundle);
                        if (!res.ok) {
                            return {status: "error", code: res.code, text: res.message};
                        }

                        const saveToProject = typeof args.saveToProject === "boolean" ? args.saveToProject : true;
                        let savedAddress: string | null = null;
                        let relativePath: string | null = null;
                        let saveNote = "";

                        if (saveToProject) {
                            const requestedName = typeof args.fileName === "string" && args.fileName.trim()
                                ? sanitizeFileName(args.fileName.replace(/\.png$/i, "")) + ".png"
                                : res.output.suggestedFileName;
                            const targetAddr = PROJECT_SCHEME + "插图/" + requestedName;
                            const expanded = services.resources.expand(targetAddr);
                            if (!expanded.ok) {
                                saveNote = `未写入作品目录（${expanded.code}：${expanded.detail}），已保存至工作室历史缓存。`;
                            } else {
                                const scoped = services.resources.call(
                                    ctx,
                                    {title: "NovelAI 生成插图"},
                                );
                                const staged = await scoped.stage(
                                    targetAddr,
                                    async (sink) => {
                                        await sink.write(res.pngBytes);
                                    },
                                    {expect: "any", createParents: true},
                                );
                                if (!staged.ok) {
                                    saveNote = `写入作品目录失败（${staged.code}：${staged.detail}），已保存至工作室历史缓存。`;
                                } else {
                                    await markHistorySaved(res.output.historyId, requestedName);
                                    savedAddress = expanded.address;
                                    relativePath = "插图/" + requestedName;
                                    saveNote = `已保存至 ${targetAddr}（${expanded.address}）`;
                                }
                            }
                        } else {
                            saveNote = "已保存至工作室历史缓存（未写入作品插图目录）。";
                        }

                        const lines = [
                            `NovelAI 生图完成（${res.output.width}x${res.output.height}，seed=${res.output.seed}，model=${res.output.model}）`,
                            saveNote,
                        ];

                        return {
                            text: lines.join("\n"),
                            images: [{
                                data: bytesToBase64(res.pngBytes),
                                mime: "image/png",
                                width: res.output.width,
                                height: res.output.height,
                            }],
                            details: {
                                historyId: res.output.historyId,
                                seed: res.output.seed,
                                width: res.output.width,
                                height: res.output.height,
                                model: res.output.model,
                                savedAddress,
                                relativePath,
                                finalPositive: res.output.finalPositive,
                                finalNegative: res.output.finalNegative,
                            },
                        };
                    },
                }),
            };

            return {
                remote: [
                    provideRemote(studioServerContract, () => ({
                        methods: {
                            getState: async (_input, {ok, fail}) => {
                                const b = await readOrInitBundle(bundleHandle, legacyHandle);
                                if (!b.ok) return fail("storage-failed", {message: b.message});
                                const h = await readHistory(historyHandle);
                                if (!h.ok) return fail("storage-failed", {message: h.message});
                                return ok({bundle: b.value, history: [...h.value.items]});
                            },
                            saveBundle: async (input, {ok, fail}) => {
                                const saved = await saveBundleSafe(input);
                                if (!saved.ok) return fail("storage-failed", {message: saved.message});
                                return ok({savedAt: new Date().toISOString()});
                            },
                            resetDefaultPresets: async (_input, {ok, fail}) => {
                                const current = await readOrInitBundle(bundleHandle, legacyHandle);
                                if (!current.ok) return fail("storage-failed", {message: current.message});
                                const customPresets = (current.value.presets ?? []).filter((p) => p.id !== "default");
                                const defaultProfile = {
                                    id: "default",
                                    name: "默认预设",
                                    defaults: cloneStudioData(DEFAULT_STUDIO_BUNDLE.defaults),
                                    prompts: cloneStudioData(DEFAULT_STUDIO_BUNDLE.prompts),
                                };
                                const next = normalizeStudioBundle({
                                    api: current.value.api,
                                    defaults: cloneStudioData(DEFAULT_STUDIO_BUNDLE.defaults),
                                    prompts: cloneStudioData(DEFAULT_STUDIO_BUNDLE.prompts),
                                    characters: cloneStudioData(DEFAULT_STUDIO_BUNDLE.characters),
                                    activePresetId: "default",
                                    presets: [defaultProfile, ...customPresets],
                                });
                                const saved = await saveBundleSafe(next);
                                if (!saved.ok) return fail("storage-failed", {message: saved.message});
                                return ok(next);
                            },
                            testConnection: async ({endpoint, apiKey}, {ok, fail, signal}) => {
                                const res = await runConnectionTest(endpoint, apiKey, signal);
                                if (!res.ok) {
                                    return res.code === "missing-config"
                                        ? fail("missing-config", {message: res.message})
                                        : fail("storage-failed", {message: res.message});
                                }
                                return ok(res.result);
                            },
                            generate: async (input, {ok, fail, signal}) => {
                                const res = await runGeneration(input, signal);
                                if (!res.ok) {
                                    switch (res.code) {
                                        case "missing-config": return fail("missing-config", {message: res.message});
                                        case "api-error": return fail("api-error", {message: res.message});
                                        case "invalid-image": return fail("invalid-image", {message: res.message});
                                        case "storage-failed": return fail("storage-failed", {message: res.message});
                                    }
                                }
                                return ok(res.output);
                            },
                            readImageChunk: async ({historyId, offset, length}, {ok, fail, signal}) => {
                                const safeId = sanitizeId(historyId);
                                let bytes = pngCache.get(safeId);
                                if (bytes === undefined) {
                                    const disk = await files.read(USER_SCHEME + CACHE_DIR + "/" + safeId + ".png", {signal});
                                    if (!disk.ok) {
                                        return fail("not-found", {message: "缓存图片不存在或已清理：" + disk.code});
                                    }
                                    bytes = disk.value.bytes;
                                    putPngCache(safeId, bytes);
                                }
                                const totalBytes = bytes.byteLength;
                                const end = Math.min(totalBytes, offset + length);
                                const slice = offset >= totalBytes ? new Uint8Array(0) : bytes.subarray(offset, end);
                                return ok({
                                    chunkBase64: bytesToBase64(slice),
                                    totalBytes,
                                    eof: end >= totalBytes,
                                });
                            },
                            markSaved: async ({historyId, fileName}, {ok, fail}) => {
                                const saved = await markHistorySaved(historyId, fileName);
                                if (!saved) return fail("storage-failed", {message: "更新历史记录失败"});
                                return ok(true);
                            },
                            deleteHistoryItem: async ({historyId}, {ok, fail}) => {
                                const deleted = await deleteHistoryOne(historyId);
                                if (!deleted.ok) return fail("storage-failed", {message: deleted.message});
                                return ok(true);
                            },
                            clearHistory: async (_input, {ok, fail}) => {
                                const current = await readHistory(historyHandle);
                                if (!current.ok) return fail("storage-failed", {message: current.message});
                                const oldIds = current.value.items.map((item) => item.id);
                                const res = await historyHandle.reset({items: []}, {expect: current.revision});
                                if (!res.ok) return fail("storage-failed", {message: res.code + ": " + res.detail});
                                void deleteCacheIds(oldIds);
                                pngCache.clear();
                                emitStateChange("history");
                                return ok(true);
                            },
                            suggestTags: async ({query, limit, artistOnly}, {ok}) => {
                                const items = await suggestDanbooruTags(query, limit ?? 10, artistOnly ?? false);
                                return ok({items});
                            },
                            validateTags: async ({items, checkOnline}, {ok}) => {
                                const validated = await validateDanbooruTags(items, checkOnline ?? true);
                                return ok({items: validated});
                            },
                        },
                        events: {
                            stateChanged,
                        },
                    })),
                ],
                rawContributions: {
                    [TOOLS_POINT]: {
                        [LIST_PRESETS_TOOL_ID]: listPresetsImpl,
                        [SAVE_CHARACTER_TOOL_ID]: saveCharacterImpl,
                        [GENERATE_TOOL_ID]: generateImpl,
                    },
                },
            };
        },
    }),
]);
