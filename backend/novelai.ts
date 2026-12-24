import type {GenerateInput} from "../shared/contracts";
import type {AssembledPrompts} from "../shared/prompt-builder";
export {assemblePrompts} from "../shared/prompt-builder";

export function normalizeEndpoint(raw: string): string {
    const trimmed = raw.trim().replace(/\/+$/u, "");
    if (!trimmed) return "https://image.novelai.net/ai/generate-image";
    if (trimmed.endsWith("/ai/generate-image") || trimmed.endsWith("/generate-image")) return trimmed;
    try {
        const u = new URL(trimmed);
        if (u.pathname === "" || u.pathname === "/") {
            return trimmed + "/ai/generate-image";
        }
    } catch {
        // keep as-is
    }
    return trimmed;
}

export function deriveSubscriptionEndpoint(raw: string): string {
    const endpoint = normalizeEndpoint(raw);
    try {
        const u = new URL(endpoint);
        if (u.hostname === "image.novelai.net") {
            return "https://api.novelai.net/user/subscription";
        }
        return u.origin + "/user/subscription";
    } catch {
        return "https://api.novelai.net/user/subscription";
    }
}

export function friendlyApiError(status: number, errBody: string, statusText: string): string {
    const snippet = errBody.trim().slice(0, 220) || statusText || "未知错误";
    switch (status) {
        case 401:
            return "HTTP 401 鉴权失败：API Key 无效或已过期，请检查「预设与密钥」页的密钥配置。";
        case 402:
            return "HTTP 402 额度不足：当前 NovelAI 账户 Anlas 点数或订阅权限不足（" + snippet + "）。";
        case 400:
            return "HTTP 400 参数错误：请检查模型 ID、尺寸（需为 64 倍数）或采样参数（" + snippet + "）。";
        case 429:
            return "HTTP 429 请求过于频繁或并发超限：NovelAI 限流中，请稍候重试。";
        case 500:
        case 502:
        case 503:
        case 504:
        case 524:
            return "HTTP " + String(status) + " 服务端繁忙或网关超时，请稍后重试（" + snippet + "）。";
        default:
            return "HTTP " + String(status) + ": " + snippet;
    }
}

function resolveVarietySigma(model: string, varietyPlus: boolean): number | null {
    if (!varietyPlus) return null;
    const m = model.trim().toLowerCase();
    // V4 (non-4.5 / non-5) uses 19; V4.5 / V5 uses 58
    if (m.includes("diffusion-4") && !m.includes("4-5") && !m.includes("diffusion-5")) {
        return 19;
    }
    return 58;
}

export function buildNovelAiPayload(
    input: GenerateInput,
    assembled: AssembledPrompts,
    seed: number,
): Record<string, unknown> {
    const isModern = !input.model.includes("diffusion-3");
    const ucPreset = typeof input.ucPreset === "number" && Number.isFinite(input.ucPreset)
        ? Math.min(4, Math.max(0, Math.round(input.ucPreset)))
        : 0;

    if (isModern) {
        const v4PosChars = assembled.charCaptions.map((c) => ({
            centers: [c.center],
            char_caption: c.charCaption,
        }));
        const v4NegChars = assembled.charCaptions.map((c) => ({
            centers: [c.center],
            char_caption: c.negativeCaption,
        }));

        const skipCfgAboveSigma = resolveVarietySigma(input.model, Boolean(input.varietyPlus));

        const params: Record<string, unknown> = {
            params_version: 3,
            width: input.width,
            height: input.height,
            scale: input.scale,
            sampler: input.sampler,
            steps: input.steps,
            n_samples: 1,
            ucPreset,
            qualityToggle: input.qualityToggle,
            autoSmea: false,
            dynamic_thresholding: false,
            controlnet_strength: 1,
            legacy: false,
            add_original_image: true,
            cfg_rescale: input.cfgRescale,
            noise_schedule: input.noiseSchedule,
            legacy_v3_extend: false,
            skip_cfg_above_sigma: skipCfgAboveSigma,
            skip_cfg_below_sigma: 0,
            uncond_scale: 0,
            use_coords: assembled.useCoords,
            legacy_uc: false,
            normalize_reference_strength_multiple: true,
            seed,
            negative_prompt: assembled.finalNegative,
            v4_prompt: {
                caption: {
                    base_caption: assembled.finalPositive,
                    char_captions: v4PosChars,
                },
                use_coords: assembled.useCoords,
                use_order: true,
                legacy_uc: false,
            },
            v4_negative_prompt: {
                caption: {
                    base_caption: assembled.finalNegative,
                    char_captions: v4NegChars,
                },
                use_coords: assembled.useCoords,
                use_order: false,
                legacy_uc: false,
            },
        };

        return {
            input: assembled.finalPositive,
            model: input.model,
            action: "generate",
            parameters: params,
        };
    }

    return {
        input: assembled.finalPositive,
        model: input.model,
        action: "generate",
        parameters: {
            width: input.width,
            height: input.height,
            scale: input.scale,
            sampler: input.sampler,
            steps: input.steps,
            n_samples: 1,
            ucPreset,
            qualityToggle: input.qualityToggle,
            sm: false,
            sm_dyn: false,
            dynamic_thresholding: false,
            controlnet_strength: 1,
            legacy: false,
            add_original_image: true,
            cfg_rescale: input.cfgRescale,
            noise_schedule: input.noiseSchedule,
            seed,
            negative_prompt: assembled.finalNegative,
        },
    };
}
