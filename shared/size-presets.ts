export interface SizePresetOption {
    value: string;
    label: string;
    width?: number;
    height?: number;
    group?: "standard" | "large" | "small" | "custom";
}

export const SIZE_PRESETS: ReadonlyArray<SizePresetOption> = [
    // 标准 1MP 档（NovelAI 常规最佳构图分辨率）
    {value: "832x1216", label: "竖版全身 · 标准 2:3 (832×1216)", width: 832, height: 1216, group: "standard"},
    {value: "1216x832", label: "横版全景 · 标准 3:2 (1216×832)", width: 1216, height: 832, group: "standard"},
    {value: "1024x1024", label: "正方特写 · 标准 1:1 (1024×1024)", width: 1024, height: 1024, group: "standard"},
    {value: "896x1152", label: "竖版半身 · 略宽 7:9 (896×1152)", width: 896, height: 1152, group: "standard"},
    {value: "1152x896", label: "横版互动 · 略高 9:7 (1152×896)", width: 1152, height: 896, group: "standard"},
    {value: "768x1280", label: "竖版修长 · 3:5 (768×1280)", width: 768, height: 1280, group: "standard"},
    {value: "1280x768", label: "横版电影 · 5:3 (1280×768)", width: 1280, height: 768, group: "standard"},
    {value: "704x1408", label: "竖版超长 · 1:2 立绘 (704×1408)", width: 704, height: 1408, group: "standard"},
    {value: "1408x704", label: "横版超宽 · 2:1 长卷 (1408×704)", width: 1408, height: 704, group: "standard"},

    // 高清大图 / 壁纸档
    {value: "1024x1536", label: "大图竖版 · 2:3 (1024×1536)", width: 1024, height: 1536, group: "large"},
    {value: "1536x1024", label: "大图横版 · 3:2 (1536×1024)", width: 1536, height: 1024, group: "large"},
    {value: "1472x1472", label: "大图正方 · 1:1 (1472×1472)", width: 1472, height: 1472, group: "large"},
    {value: "1088x1920", label: "竖屏壁纸 · 9:16 (1088×1920)", width: 1088, height: 1920, group: "large"},
    {value: "1920x1088", label: "横屏壁纸 · 16:9 (1920×1088)", width: 1920, height: 1088, group: "large"},

    // 小图快速试错档
    {value: "512x768", label: "小图竖版 · 2:3 草稿 (512×768)", width: 512, height: 768, group: "small"},
    {value: "768x512", label: "小图横版 · 3:2 草稿 (768×512)", width: 768, height: 512, group: "small"},
    {value: "640x640", label: "小图正方 · 1:1 草稿 (640×640)", width: 640, height: 640, group: "small"},

    {value: "custom", label: "自定义尺寸 (自动对齐 64 的倍数)", group: "custom"},
];

const PRESET_MAP = new Map<string, {width: number; height: number}>(
    SIZE_PRESETS.filter((o) => o.width !== undefined && o.height !== undefined)
        .map((o) => [o.value, {width: o.width!, height: o.height!}]),
);

export function snapDimension64(raw: number | string | undefined, fallback: number): number {
    const n = Number(raw);
    const base = Number.isFinite(n) && n > 0 ? n : fallback;
    const clamped = Math.min(2048, Math.max(64, base));
    return Math.min(2048, Math.max(64, Math.round(clamped / 64) * 64));
}

export function isKnownSizePreset(value: string): boolean {
    return value !== "custom" && PRESET_MAP.has(value);
}

export function resolvePresetDimensions(
    sizePreset: string,
    customWidth?: number | string,
    customHeight?: number | string,
): {width: number; height: number} {
    if (sizePreset !== "custom") {
        const hit = PRESET_MAP.get(sizePreset);
        if (hit) return hit;
        const match = /^(\d+)\s*x\s*(\d+)$/i.exec(sizePreset.trim());
        if (match) {
            return {
                width: snapDimension64(match[1], 832),
                height: snapDimension64(match[2], 1216),
            };
        }
    }
    return {
        width: snapDimension64(customWidth, 832),
        height: snapDimension64(customHeight, 1216),
    };
}
