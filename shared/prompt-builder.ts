import type {
    CharCenter,
    CharacterPreset,
    DefaultsConfig,
    GenerateInput,
    PresetProfile,
    SelectedCharacter,
    StudioBundle,
} from "./contracts";

export interface CharCaptionEntry {
    id: string;
    label: string;
    charCaption: string;
    negativeCaption: string;
    center: CharCenter;
    hasExplicitCenter: boolean;
}

export interface AssembledPrompts {
    finalPositive: string;
    finalNegative: string;
    charCaptions: CharCaptionEntry[];
    useCoords: boolean;
    usesCharacterSlots: boolean;
}

export const EMPTY_STUDIO_BUNDLE: StudioBundle = {
    api: {
        endpoint: "https://image.novelai.net/ai/generate-image",
        apiKey: "",
    },
    defaults: {
        model: "nai-diffusion-4-5-full",
        sampler: "k_euler_ancestral",
        noiseSchedule: "karras",
        steps: 28,
        scale: 5,
        cfgRescale: 0,
        sizePreset: "832x1216",
        qualityToggle: false,
        autoSaveToProject: true,
        ucPreset: 0,
        varietyPlus: false,
    },
    prompts: {
        artistPrefix: "",
        globalNegative: "",
    },
    characters: [],
    activePresetId: "default",
    presets: [
        {
            id: "default",
            name: "默认预设",
            defaults: {
                model: "nai-diffusion-4-5-full",
                sampler: "k_euler_ancestral",
                noiseSchedule: "karras",
                steps: 28,
                scale: 5,
                cfgRescale: 0,
                sizePreset: "832x1216",
                qualityToggle: false,
                autoSaveToProject: true,
                ucPreset: 0,
                varietyPlus: false,
            },
            prompts: {
                artistPrefix: "",
                globalNegative: "",
            },
        },
    ],
};

export function cloneStudioData<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

export function normalizeDefaults(raw: DefaultsConfig): DefaultsConfig {
    return {
        model: raw.model || "nai-diffusion-4-5-full",
        sampler: raw.sampler || "k_euler_ancestral",
        noiseSchedule: raw.noiseSchedule || "karras",
        steps: Number.isFinite(raw.steps) ? Math.min(50, Math.max(1, Math.round(raw.steps))) : 28,
        scale: Number.isFinite(raw.scale) ? Math.min(20, Math.max(0, raw.scale)) : 5,
        cfgRescale: Number.isFinite(raw.cfgRescale) ? Math.min(1, Math.max(0, raw.cfgRescale)) : 0,
        sizePreset: raw.sizePreset || "832x1216",
        ...(raw.customWidth !== undefined ? {customWidth: raw.customWidth} : {}),
        ...(raw.customHeight !== undefined ? {customHeight: raw.customHeight} : {}),
        qualityToggle: Boolean(raw.qualityToggle),
        autoSaveToProject: raw.autoSaveToProject !== false,
        ucPreset: typeof raw.ucPreset === "number" && Number.isFinite(raw.ucPreset)
            ? Math.min(4, Math.max(0, Math.round(raw.ucPreset)))
            : 0,
        varietyPlus: Boolean(raw.varietyPlus),
    };
}

export function normalizeStudioBundle(raw: StudioBundle): StudioBundle {
    const baseDefaults = normalizeDefaults(cloneStudioData(raw.defaults));
    const basePrompts = cloneStudioData(raw.prompts);
    let presets: PresetProfile[] = Array.isArray(raw.presets)
        ? raw.presets.map((p) => ({
            id: p.id.trim() || "preset-" + String(Math.random()).slice(2, 8),
            name: p.name.trim() || "未命名预设",
            defaults: normalizeDefaults(cloneStudioData(p.defaults)),
            prompts: cloneStudioData(p.prompts),
        }))
        : [];

    if (presets.length === 0) {
        presets = [{
            id: "default",
            name: "默认预设",
            defaults: cloneStudioData(baseDefaults),
            prompts: cloneStudioData(basePrompts),
        }];
    }

    const activeId = raw.activePresetId && presets.some((p) => p.id === raw.activePresetId)
        ? raw.activePresetId
        : presets[0]!.id;
    const active = presets.find((p) => p.id === activeId) ?? presets[0]!;

    return {
        api: cloneStudioData(raw.api),
        defaults: cloneStudioData(active.defaults),
        prompts: cloneStudioData(active.prompts),
        characters: cloneStudioData(raw.characters),
        activePresetId: active.id,
        presets,
    };
}

export function applyPresetSelection(bundle: StudioBundle, presetId: string): StudioBundle {
    const normalized = normalizeStudioBundle(bundle);
    const target = normalized.presets?.find((p) => p.id === presetId);
    if (!target) return normalized;
    return {
        ...normalized,
        activePresetId: target.id,
        defaults: cloneStudioData(target.defaults),
        prompts: cloneStudioData(target.prompts),
    };
}

export function cleanJoin(parts: ReadonlyArray<string>): string {
    return parts
        .map((p) => p.trim().replace(/^,+|,+$/g, "").trim())
        .filter((p) => p.length > 0)
        .join(", ");
}

export function supportsV4Characters(model: string): boolean {
    const m = model.trim().toLowerCase();
    return m.length > 0 && !m.includes("diffusion-3");
}

function charSnippet(char: CharacterPreset | undefined, sel: SelectedCharacter): string {
    const segs: string[] = [];
    if (char && char.traits.trim()) {
        segs.push(char.traits);
    }
    if (char && sel.outfitIndex !== null && sel.outfitIndex >= 0 && sel.outfitIndex < char.outfits.length) {
        segs.push(char.outfits[sel.outfitIndex]!.tags);
    }
    if (sel.prompt && sel.prompt.trim()) {
        segs.push(sel.prompt);
    }
    return cleanJoin(segs);
}

function charNegativeSnippet(char: CharacterPreset | undefined, sel: SelectedCharacter): string {
    const segs: string[] = [];
    if (char && char.negativePrompt.trim()) {
        segs.push(char.negativePrompt);
    }
    if (sel.negative && sel.negative.trim()) {
        segs.push(sel.negative);
    }
    return cleanJoin(segs);
}

export function assemblePrompts(
    bundle: StudioBundle,
    input: Pick<
        GenerateInput,
        "scenePrompt" | "sceneNegative" | "useArtistPrefix" | "useGlobalNegative" | "selectedCharacters"
    > & {model?: string; useCharacterPrompts?: boolean},
): AssembledPrompts {
    const posParts: string[] = [];
    const negParts: string[] = [];

    if (input.useArtistPrefix && bundle.prompts.artistPrefix.trim()) {
        posParts.push(bundle.prompts.artistPrefix);
    }
    if (input.useGlobalNegative && bundle.prompts.globalNegative.trim()) {
        negParts.push(bundle.prompts.globalNegative);
    }

    const byId = new Map(bundle.characters.map((c) => [c.id, c]));
    const canUseV4Slots =
        input.useCharacterPrompts !== false
        && supportsV4Characters(input.model ?? bundle.defaults.model)
        && input.selectedCharacters.length > 0;

    const charCaptions: CharCaptionEntry[] = [];
    let hasAnyExplicitCenter = false;

    if (canUseV4Slots) {
        for (const sel of input.selectedCharacters) {
            const ch = sel.id === "__custom__" ? undefined : byId.get(sel.id);
            const charCaption = charSnippet(ch, sel);
            const negativeCaption = charNegativeSnippet(ch, sel);
            const hasExplicitCenter = sel.center !== undefined && sel.center !== null;
            if (hasExplicitCenter) hasAnyExplicitCenter = true;
            if (!charCaption && !negativeCaption) continue;
            charCaptions.push({
                id: sel.id,
                label: ch ? ch.cnName : "自定义角色",
                charCaption,
                negativeCaption,
                center: sel.center ?? {x: 0.5, y: 0.5},
                hasExplicitCenter,
            });
        }
    }

    const usesCharacterSlots = canUseV4Slots && charCaptions.length > 0;

    if (!usesCharacterSlots) {
        for (const sel of input.selectedCharacters) {
            const ch = sel.id === "__custom__" ? undefined : byId.get(sel.id);
            const snippet = charSnippet(ch, sel);
            if (snippet) posParts.push(snippet);
            const negSnippet = charNegativeSnippet(ch, sel);
            if (negSnippet) negParts.push(negSnippet);
        }
    }

    if (input.scenePrompt.trim()) posParts.push(input.scenePrompt);
    if (input.sceneNegative.trim()) negParts.push(input.sceneNegative);

    return {
        finalPositive: cleanJoin(posParts),
        finalNegative: cleanJoin(negParts),
        charCaptions: usesCharacterSlots ? charCaptions : [],
        useCoords: usesCharacterSlots && hasAnyExplicitCenter,
        usesCharacterSlots,
    };
}
