export interface A1111WeightInfo {
    inner: string;
    weight: string;
}

export interface ParsedTagToken {
    raw: string;
    prefixShell: string;
    core: string;
    suffixShell: string;
    normalized: string;
    hasArtistPrefix: boolean;
    interactionPrefix: "source#" | "target#" | "mutual#" | null;
    isSpecialSyntax: boolean;
    a1111Weight: A1111WeightInfo | null;
    start: number;
    end: number;
}

/**
 * 将类似 "  2.0::source#black_wolf_ears:: " 剥离为外壳 + 干净的词芯
 */
export function splitWeightShell(segment: string): {
    prefixShell: string;
    core: string;
    suffixShell: string;
    interactionPrefix: "source#" | "target#" | "mutual#" | null;
} {
    let working = segment;
    let prefixShell = "";
    let suffixShell = "";
    let interactionPrefix: "source#" | "target#" | "mutual#" | null = null;

    const leadWs = /^\s*/.exec(working)?.[0] ?? "";
    if (leadWs) {
        prefixShell += leadWs;
        working = working.slice(leadWs.length);
    }

    const trailWs = /\s*$/.exec(working)?.[0] ?? "";
    if (trailWs) {
        suffixShell = trailWs + suffixShell;
        working = working.slice(0, working.length - trailWs.length);
    }

    // 剥离前导权重 "1.5::" / "-2.0::" 以及花括号/方括号 "{", "["
    let changed = true;
    while (changed && working.length > 0) {
        changed = false;
        const wMatch = /^([+-]?\d+(?:\.\d+)?::)/.exec(working);
        if (wMatch) {
            prefixShell += wMatch[1]!;
            working = working.slice(wMatch[1]!.length);
            changed = true;
            continue;
        }
        if (working.startsWith("{") || working.startsWith("[")) {
            prefixShell += working[0]!;
            working = working.slice(1);
            changed = true;
        }
    }

    // 剥离尾部权重结束符 "::" 以及 "}", "]"
    changed = true;
    while (changed && working.length > 0) {
        changed = false;
        if (working.endsWith("::")) {
            suffixShell = "::" + suffixShell;
            working = working.slice(0, -2);
            changed = true;
            continue;
        }
        if (working.endsWith("}") || working.endsWith("]")) {
            suffixShell = working[working.length - 1]! + suffixShell;
            working = working.slice(0, -1);
            changed = true;
        }
    }

    // 词芯前后可能还有一层空格（如 "2.0:: wolf girl ::"）
    const coreLead = /^\s*/.exec(working)?.[0] ?? "";
    if (coreLead) {
        prefixShell += coreLead;
        working = working.slice(coreLead.length);
    }
    const coreTrail = /\s*$/.exec(working)?.[0] ?? "";
    if (coreTrail) {
        suffixShell = coreTrail + suffixShell;
        working = working.slice(0, working.length - coreTrail.length);
    }

    // NovelAI V4/V4.5 多角色交互语法：source# / target# / mutual#
    const interMatch = /^(source#|target#|mutual#)/i.exec(working);
    if (interMatch) {
        const rawInter = interMatch[1]!;
        interactionPrefix = rawInter.toLowerCase() as "source#" | "target#" | "mutual#";
        prefixShell += rawInter;
        working = working.slice(rawInter.length);
        const afterInterWs = /^\s*/.exec(working)?.[0] ?? "";
        if (afterInterWs) {
            prefixShell += afterInterWs;
            working = working.slice(afterInterWs.length);
        }
    }

    return {prefixShell, core: working, suffixShell, interactionPrefix};
}

export function detectA1111Weight(core: string): A1111WeightInfo | null {
    const m = /^\((.+?):\s*([+-]?\d+(?:\.\d+)?)\)$/.exec(core.trim());
    if (!m) return null;
    const inner = m[1]!.trim();
    const weight = m[2]!.trim();
    if (!inner || !weight) return null;
    return {inner, weight};
}

export function isNaiSpecialSyntax(core: string): boolean {
    const trimmed = core.trim();
    if (/^text\s*:/i.test(trimmed)) return true;
    if (/^year\s+\d{4}$/i.test(trimmed)) return true;
    return false;
}

export function normalizeTagKey(core: string): {key: string; hasArtistPrefix: boolean} {
    let clean = core.trim().toLowerCase();
    let hasArtistPrefix = false;
    if (clean.startsWith("artist:")) {
        hasArtistPrefix = true;
        clean = clean.slice("artist:".length).trim();
    }
    // 去掉转义反斜杠，例如 \( -> (
    clean = clean.replace(/\\([()])/g, "$1");
    // 空格转下划线（非纯表情符号时）
    if (/[a-z0-9\u4e00-\u9fff]/i.test(clean)) {
        clean = clean.replace(/\s+/g, "_");
    }
    return {key: clean, hasArtistPrefix};
}

export function formatTagForDisplaySpace(tag: string, hasArtistPrefix = false): string {
    const clean = tag.trim();
    const spaced = /[a-z0-9]/i.test(clean) ? clean.replace(/_/g, " ") : clean;
    return hasArtistPrefix && !spaced.startsWith("artist:") ? "artist:" + spaced : spaced;
}

export function parsePromptTags(text: string): ParsedTagToken[] {
    const out: ParsedTagToken[] = [];
    let start = 0;
    for (let i = 0; i <= text.length; i += 1) {
        const ch = i < text.length ? text[i] : ",";
        if (ch === "," || ch === "\n") {
            const raw = text.slice(start, i);
            const {prefixShell, core, suffixShell, interactionPrefix} = splitWeightShell(raw);
            if (core.length > 0) {
                const a1111Weight = detectA1111Weight(core);
                const isSpecialSyntax = !a1111Weight && isNaiSpecialSyntax(core);
                const keySource = a1111Weight ? a1111Weight.inner : core;
                const {key, hasArtistPrefix} = normalizeTagKey(keySource);
                if (key.length > 0) {
                    out.push({
                        raw,
                        prefixShell,
                        core,
                        suffixShell,
                        normalized: key,
                        hasArtistPrefix,
                        interactionPrefix,
                        isSpecialSyntax,
                        a1111Weight,
                        start,
                        end: i,
                    });
                }
            }
            start = i + 1;
        }
    }
    return out;
}

export interface CursorSegment {
    start: number;
    end: number;
    raw: string;
    prefixShell: string;
    core: string;
    suffixShell: string;
    query: string;
    hasArtistPrefix: boolean;
}

export function extractCursorSegment(text: string, cursorPos: number): CursorSegment | null {
    const pos = Math.max(0, Math.min(text.length, cursorPos));
    let segStart = 0;
    for (let i = pos - 1; i >= 0; i -= 1) {
        if (text[i] === "," || text[i] === "\n") {
            segStart = i + 1;
            break;
        }
    }
    let segEnd = text.length;
    for (let i = pos; i < text.length; i += 1) {
        if (text[i] === "," || text[i] === "\n") {
            segEnd = i;
            break;
        }
    }

    const raw = text.slice(segStart, segEnd);
    const {prefixShell, core, suffixShell} = splitWeightShell(raw);
    const coreStart = segStart + prefixShell.length;
    const coreEnd = segEnd - suffixShell.length;

    // 只有当光标落在词芯附近（允许紧贴词芯末尾）时才触发补全
    if (pos < coreStart || pos > coreEnd + 1) {
        if (core.length === 0 && pos >= coreStart) {
            return {
                start: segStart,
                end: segEnd,
                raw,
                prefixShell,
                core,
                suffixShell,
                query: "",
                hasArtistPrefix: false,
            };
        }
        return null;
    }

    const {key, hasArtistPrefix} = normalizeTagKey(core);
    return {
        start: segStart,
        end: segEnd,
        raw,
        prefixShell,
        core,
        suffixShell,
        query: key,
        hasArtistPrefix,
    };
}
