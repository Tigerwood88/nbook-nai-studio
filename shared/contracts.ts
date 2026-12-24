import {Type} from "typebox";
import type {Static} from "typebox";

import {definePlugin, remoteService} from "@notnotype/nb-plugin-sdk";
import {command} from "@notnotype/nb-plugin-sdk/commands";

export const plugin = definePlugin({
    id: "nai.studio",
    version: "0.4.2",
    locations: ["server", "project", "browser"],
});

export const OutfitPresetSchema = Type.Object({
    name: Type.String(),
    tags: Type.String(),
}, {additionalProperties: false});

export type OutfitPreset = Static<typeof OutfitPresetSchema>;

export const CharacterPresetSchema = Type.Object({
    id: Type.String({minLength: 1}),
    cnName: Type.String(),
    enName: Type.String(),
    traits: Type.String(),
    negativePrompt: Type.String(),
    outfits: Type.Array(OutfitPresetSchema),
}, {additionalProperties: false});

export type CharacterPreset = Static<typeof CharacterPresetSchema>;

export const ApiConfigSchema = Type.Object({
    endpoint: Type.String(),
    apiKey: Type.String(),
}, {additionalProperties: false});

export const DefaultsConfigSchema = Type.Object({
    model: Type.String(),
    sampler: Type.String(),
    noiseSchedule: Type.String(),
    steps: Type.Integer({minimum: 1, maximum: 50}),
    scale: Type.Number({minimum: 0, maximum: 20}),
    cfgRescale: Type.Number({minimum: 0, maximum: 1}),
    sizePreset: Type.String(),
    customWidth: Type.Optional(Type.Integer({minimum: 64, maximum: 2048})),
    customHeight: Type.Optional(Type.Integer({minimum: 64, maximum: 2048})),
    qualityToggle: Type.Boolean(),
    autoSaveToProject: Type.Boolean(),
    ucPreset: Type.Optional(Type.Integer({minimum: 0, maximum: 4})),
    varietyPlus: Type.Optional(Type.Boolean()),
}, {additionalProperties: false});

export type DefaultsConfig = Static<typeof DefaultsConfigSchema>;

export const PromptsConfigSchema = Type.Object({
    artistPrefix: Type.String(),
    globalNegative: Type.String(),
}, {additionalProperties: false});

export type PromptsConfig = Static<typeof PromptsConfigSchema>;

export const PresetProfileSchema = Type.Object({
    id: Type.String({minLength: 1}),
    name: Type.String({minLength: 1}),
    defaults: DefaultsConfigSchema,
    prompts: PromptsConfigSchema,
}, {additionalProperties: false});

export type PresetProfile = Static<typeof PresetProfileSchema>;

export const StudioBundleSchema = Type.Object({
    api: ApiConfigSchema,
    defaults: DefaultsConfigSchema,
    prompts: PromptsConfigSchema,
    characters: Type.Array(CharacterPresetSchema),
    activePresetId: Type.Optional(Type.String()),
    presets: Type.Optional(Type.Array(PresetProfileSchema)),
}, {additionalProperties: false});

export type StudioBundle = Static<typeof StudioBundleSchema>;

export const LegacyStudioBundleSchema = Type.Object({
    api: ApiConfigSchema,
    defaults: DefaultsConfigSchema,
    prompts: PromptsConfigSchema,
    characters: Type.Array(Type.Object({
        id: Type.String({minLength: 1}),
        cnName: Type.String(),
        enName: Type.String(),
        triggerWords: Type.String(),
        profileTraits: Type.String(),
        facialAppearance: Type.String(),
        facialBack: Type.String(),
        upperSfw: Type.String(),
        upperBackSfw: Type.String(),
        lowerSfw: Type.String(),
        lowerBackSfw: Type.String(),
        upperNsfw: Type.String(),
        upperBackNsfw: Type.String(),
        lowerNsfw: Type.String(),
        lowerBackNsfw: Type.String(),
        negativePrompt: Type.String(),
        outfits: Type.Array(Type.Object({
            cnName: Type.String(),
            enName: Type.String(),
            upper: Type.String(),
            upperBack: Type.String(),
            lower: Type.String(),
            lowerBack: Type.String(),
        }, {additionalProperties: false})),
    }, {additionalProperties: false})),
}, {additionalProperties: false});

export type LegacyStudioBundle = Static<typeof LegacyStudioBundleSchema>;

export const CharCenterSchema = Type.Object({
    x: Type.Number({minimum: 0, maximum: 1}),
    y: Type.Number({minimum: 0, maximum: 1}),
}, {additionalProperties: false});

export type CharCenter = Static<typeof CharCenterSchema>;

export const SelectedCharacterSchema = Type.Object({
    id: Type.String(),
    outfitIndex: Type.Union([Type.Integer({minimum: 0}), Type.Null()]),
    prompt: Type.Optional(Type.String()),
    negative: Type.Optional(Type.String()),
    center: Type.Optional(Type.Union([CharCenterSchema, Type.Null()])),
}, {additionalProperties: false});

export type SelectedCharacter = Static<typeof SelectedCharacterSchema>;

export const HistoryEntrySchema = Type.Object({
    id: Type.String(),
    createdAt: Type.String(),
    seed: Type.Integer(),
    model: Type.String(),
    width: Type.Integer(),
    height: Type.Integer(),
    scenePrompt: Type.String(),
    finalPositive: Type.String(),
    finalNegative: Type.String(),
    savedFileName: Type.Union([Type.String(), Type.Null()]),
    sceneNegative: Type.Optional(Type.String()),
    steps: Type.Optional(Type.Integer()),
    scale: Type.Optional(Type.Number()),
    cfgRescale: Type.Optional(Type.Number()),
    sampler: Type.Optional(Type.String()),
    noiseSchedule: Type.Optional(Type.String()),
    qualityToggle: Type.Optional(Type.Boolean()),
    ucPreset: Type.Optional(Type.Integer()),
    varietyPlus: Type.Optional(Type.Boolean()),
    useArtistPrefix: Type.Optional(Type.Boolean()),
    useGlobalNegative: Type.Optional(Type.Boolean()),
    useCharacterPrompts: Type.Optional(Type.Boolean()),
    selectedCharacters: Type.Optional(Type.Array(SelectedCharacterSchema)),
}, {additionalProperties: false});

export type HistoryEntry = Static<typeof HistoryEntrySchema>;

export const GenerateInputSchema = Type.Object({
    scenePrompt: Type.String(),
    sceneNegative: Type.String(),
    model: Type.String(),
    width: Type.Integer({minimum: 64, maximum: 2048}),
    height: Type.Integer({minimum: 64, maximum: 2048}),
    steps: Type.Integer({minimum: 1, maximum: 50}),
    scale: Type.Number({minimum: 0, maximum: 20}),
    cfgRescale: Type.Number({minimum: 0, maximum: 1}),
    sampler: Type.String(),
    noiseSchedule: Type.String(),
    seed: Type.Union([Type.Integer({minimum: 0}), Type.Null()]),
    useArtistPrefix: Type.Boolean(),
    useGlobalNegative: Type.Boolean(),
    qualityToggle: Type.Boolean(),
    ucPreset: Type.Optional(Type.Integer({minimum: 0, maximum: 4})),
    varietyPlus: Type.Optional(Type.Boolean()),
    useCharacterPrompts: Type.Optional(Type.Boolean()),
    selectedCharacters: Type.Array(SelectedCharacterSchema),
    filePrefix: Type.String(),
}, {additionalProperties: false});

export type GenerateInput = Static<typeof GenerateInputSchema>;

export const GenerateOutputSchema = Type.Object({
    historyId: Type.String(),
    byteLength: Type.Integer({minimum: 0}),
    seed: Type.Integer(),
    width: Type.Integer(),
    height: Type.Integer(),
    model: Type.String(),
    finalPositive: Type.String(),
    finalNegative: Type.String(),
    suggestedFileName: Type.String(),
}, {additionalProperties: false});

export type GenerateOutput = Static<typeof GenerateOutputSchema>;

export const ServerStateSchema = Type.Object({
    bundle: StudioBundleSchema,
    history: Type.Array(HistoryEntrySchema),
}, {additionalProperties: false});

export type ServerState = Static<typeof ServerStateSchema>;

export const ConnectionTestResultSchema = Type.Object({
    connected: Type.Boolean(),
    status: Type.Integer(),
    message: Type.String(),
    tier: Type.Optional(Type.Integer()),
    anlas: Type.Optional(Type.Integer()),
    fixedAnlas: Type.Optional(Type.Integer()),
    purchasedAnlas: Type.Optional(Type.Integer()),
}, {additionalProperties: false});

export type ConnectionTestResult = Static<typeof ConnectionTestResultSchema>;

export const StateChangedPayloadSchema = Type.Object({
    kind: Type.Union([
        Type.Literal("bundle"),
        Type.Literal("history"),
        Type.Literal("all"),
    ]),
    updatedAt: Type.String(),
}, {additionalProperties: false});

export type StateChangedPayload = Static<typeof StateChangedPayloadSchema>;

export const TagSuggestionSchema = Type.Object({
    tag: Type.String(),
    displayTag: Type.String(),
    zh: Type.String(),
    category: Type.Integer(),
    postCount: Type.Integer(),
    matchType: Type.Union([
        Type.Literal("exact"),
        Type.Literal("prefix"),
        Type.Literal("acronym"),
        Type.Literal("alias"),
        Type.Literal("contains"),
        Type.Literal("zh"),
        Type.Literal("online"),
    ]),
}, {additionalProperties: false});

export type TagSuggestion = Static<typeof TagSuggestionSchema>;

export const TagValidationItemSchema = Type.Object({
    query: Type.String(),
    normalized: Type.String(),
    status: Type.Union([
        Type.Literal("valid"),
        Type.Literal("alias"),
        Type.Literal("deprecated"),
        Type.Literal("unknown"),
    ]),
    canonical: Type.String(),
    displayCanonical: Type.String(),
    zh: Type.String(),
    category: Type.Integer(),
    postCount: Type.Integer(),
    source: Type.Union([Type.Literal("local"), Type.Literal("online")]),
}, {additionalProperties: false});

export type TagValidationItem = Static<typeof TagValidationItemSchema>;

const Empty = Type.Object({}, {additionalProperties: false});
const ErrorDetail = Type.Object({message: Type.String()}, {additionalProperties: false});

export const studioServerContract = remoteService(plugin, {
    name: "server",
    version: 1,
    provider: "server",
    callers: ["browser"],
    methods: {
        getState: {
            input: Empty,
            output: ServerStateSchema,
            effect: "read",
            errors: {"storage-failed": ErrorDetail},
        },
        saveBundle: {
            input: StudioBundleSchema,
            output: Type.Object({savedAt: Type.String()}, {additionalProperties: false}),
            effect: "write",
            errors: {"storage-failed": ErrorDetail},
        },
        resetDefaultPresets: {
            input: Empty,
            output: StudioBundleSchema,
            effect: "write",
            errors: {"storage-failed": ErrorDetail},
        },
        testConnection: {
            input: Type.Object({
                endpoint: Type.Optional(Type.String()),
                apiKey: Type.Optional(Type.String()),
            }, {additionalProperties: false}),
            output: ConnectionTestResultSchema,
            effect: "read",
            errors: {"missing-config": ErrorDetail, "storage-failed": ErrorDetail},
        },
        generate: {
            input: GenerateInputSchema,
            output: GenerateOutputSchema,
            effect: "write",
            errors: {
                "missing-config": ErrorDetail,
                "api-error": ErrorDetail,
                "invalid-image": ErrorDetail,
                "storage-failed": ErrorDetail,
            },
        },
        readImageChunk: {
            input: Type.Object({
                historyId: Type.String({minLength: 1}),
                offset: Type.Integer({minimum: 0}),
                length: Type.Integer({minimum: 1, maximum: 262144}),
            }, {additionalProperties: false}),
            output: Type.Object({
                chunkBase64: Type.String(),
                totalBytes: Type.Integer({minimum: 0}),
                eof: Type.Boolean(),
            }, {additionalProperties: false}),
            effect: "read",
            errors: {"not-found": ErrorDetail, "file-failed": ErrorDetail},
        },
        markSaved: {
            input: Type.Object({historyId: Type.String(), fileName: Type.String()}, {additionalProperties: false}),
            output: Type.Boolean(),
            effect: "write",
            errors: {"storage-failed": ErrorDetail},
        },
        deleteHistoryItem: {
            input: Type.Object({historyId: Type.String({minLength: 1})}, {additionalProperties: false}),
            output: Type.Boolean(),
            effect: "write",
            errors: {"storage-failed": ErrorDetail},
        },
        clearHistory: {
            input: Empty,
            output: Type.Boolean(),
            effect: "write",
            errors: {"storage-failed": ErrorDetail},
        },
        suggestTags: {
            input: Type.Object({
                query: Type.String(),
                limit: Type.Optional(Type.Integer({minimum: 1, maximum: 30})),
                artistOnly: Type.Optional(Type.Boolean()),
            }, {additionalProperties: false}),
            output: Type.Object({
                items: Type.Array(TagSuggestionSchema),
            }, {additionalProperties: false}),
            effect: "read",
            errors: {"storage-failed": ErrorDetail},
        },
        validateTags: {
            input: Type.Object({
                items: Type.Array(Type.Object({
                    query: Type.String(),
                    normalized: Type.String(),
                    hasArtistPrefix: Type.Boolean(),
                }, {additionalProperties: false})),
                checkOnline: Type.Optional(Type.Boolean()),
            }, {additionalProperties: false}),
            output: Type.Object({
                items: Type.Array(TagValidationItemSchema),
            }, {additionalProperties: false}),
            effect: "read",
            errors: {"storage-failed": ErrorDetail},
        },
    },
    events: {
        stateChanged: {
            filter: Empty,
            payload: StateChangedPayloadSchema,
        },
    },
});

export const studioProjectContract = remoteService(plugin, {
    name: "project",
    version: 1,
    provider: "project",
    callers: ["browser"],
    methods: {
        saveCachedIllustration: {
            input: Type.Object({
                historyId: Type.String({minLength: 1}),
                fileName: Type.String({minLength: 1}),
            }, {additionalProperties: false}),
            output: Type.Object({relativePath: Type.String()}, {additionalProperties: false}),
            effect: "write",
            errors: {"file-failed": ErrorDetail},
        },
        beginIllustration: {
            input: Type.Object({fileName: Type.String({minLength: 1})}, {additionalProperties: false}),
            output: Type.Object({uploadId: Type.String()}, {additionalProperties: false}),
            effect: "write",
            errors: {"file-failed": ErrorDetail},
        },
        writeIllustrationChunk: {
            input: Type.Object({uploadId: Type.String({minLength: 1}), chunkBase64: Type.String({minLength: 1})}, {additionalProperties: false}),
            output: Type.Object({receivedBytes: Type.Integer({minimum: 0})}, {additionalProperties: false}),
            effect: "write",
            errors: {"file-failed": ErrorDetail},
        },
        commitIllustration: {
            input: Type.Object({uploadId: Type.String({minLength: 1})}, {additionalProperties: false}),
            output: Type.Object({relativePath: Type.String()}, {additionalProperties: false}),
            effect: "write",
            errors: {"file-failed": ErrorDetail},
        },
        listMarkdownFiles: {
            input: Empty,
            output: Type.Object({files: Type.Array(Type.String())}, {additionalProperties: false}),
            effect: "read",
            errors: {"file-failed": ErrorDetail},
        },
        appendImage: {
            input: Type.Object({
                relPath: Type.String({minLength: 1}),
                alt: Type.String(),
                fileName: Type.String({minLength: 1}),
                title: Type.String(),
                position: Type.Optional(Type.Union([Type.Literal("end"), Type.Literal("after-h1")])),
            }, {additionalProperties: false}),
            output: Type.Object({markdownLine: Type.String()}, {additionalProperties: false}),
            effect: "write",
            errors: {"file-failed": ErrorDetail},
        },
        importLegacyCharacters: {
            input: Empty,
            output: Type.Object({characters: Type.Array(CharacterPresetSchema)}, {additionalProperties: false}),
            effect: "read",
            errors: {"file-failed": ErrorDetail},
        },
    },
});

export const openStudioCommand = command(plugin, {
    name: "open",
    description: "Open the NovelAI Studio sidebar panel",
    effect: "read",
});
