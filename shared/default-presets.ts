import type {StudioBundle} from "./contracts";

export const DEFAULT_STUDIO_BUNDLE: StudioBundle = {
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
        artistPrefix: "best quality, very aesthetic, masterpiece, absurdres, no text",
        globalNegative: "lowres, worst quality, bad quality, displeasing, very displeasing, bad anatomy, bad hands, extra digits, fewer digits, missing fingers, bad proportions, text, error, watermark, signature, username, blurry, chromatic aberration, jpeg artifacts",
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
                artistPrefix: "best quality, very aesthetic, masterpiece, absurdres, no text",
                globalNegative: "lowres, worst quality, bad quality, displeasing, very displeasing, bad anatomy, bad hands, extra digits, fewer digits, missing fingers, bad proportions, text, error, watermark, signature, username, blurry, chromatic aberration, jpeg artifacts",
            },
        },
    ],
};
