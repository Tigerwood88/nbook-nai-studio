import {DANBOORU_DICT_GZ_B64} from "./danbooru-dict-data";

export interface TagSuggestionItem {
    tag: string;
    displayTag: string;
    zh: string;
    category: number;
    postCount: number;
    matchType: "exact" | "prefix" | "acronym" | "alias" | "contains" | "zh" | "online";
}

export interface TagValidationItem {
    query: string;
    normalized: string;
    status: "valid" | "alias" | "deprecated" | "unknown";
    canonical: string;
    displayCanonical: string;
    zh: string;
    category: number;
    postCount: number;
    source: "local" | "online";
}

interface DictEntry {
    name: string;
    category: number;
    postCount: number;
    zh: string;
    zhLower: string;
    aliases: string[];
    acronym: string;
    noSep: string;
    logScore: number;
}

interface DictIndex {
    entries: DictEntry[];
    zhEntries: DictEntry[];
    artistEntries: DictEntry[];
    byName: Map<string, DictEntry>;
    aliasMap: Map<string, DictEntry>;
}

let indexPromise: Promise<DictIndex> | null = null;
const onlineValidationCache = new Map<string, TagValidationItem>();
const MAX_ONLINE_CACHE = 500;

interface NodeBufferLike {
    from(input: string, encoding: "base64"): Uint8Array;
}

function getRuntimeBuffer(): NodeBufferLike | undefined {
    const g = globalThis as {Buffer?: NodeBufferLike};
    return g.Buffer;
}

function computeAcronym(name: string): string {
    const parts = name.split(/[_\-\s/]+/).filter(Boolean);
    if (parts.length <= 1) return "";
    let out = "";
    for (const p of parts) {
        const ch = p[0];
        if (ch && /[a-z0-9]/i.test(ch)) out += ch;
    }
    return out;
}

function toDisplaySpace(tag: string, hasArtistPrefix = false): string {
    const spaced = /[a-z0-9]/i.test(tag) ? tag.replace(/_/g, " ") : tag;
    return hasArtistPrefix && !spaced.startsWith("artist:") ? "artist:" + spaced : spaced;
}

function base64ToUint8(b64: string): Uint8Array<ArrayBuffer> {
    const Buf = getRuntimeBuffer();
    if (Buf) {
        const view = Buf.from(b64, "base64");
        const copy = new Uint8Array(new ArrayBuffer(view.byteLength));
        copy.set(view);
        return copy;
    }
    const bin = atob(b64);
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i += 1) {
        out[i] = bin.charCodeAt(i);
    }
    return out;
}

async function loadDictIndex(): Promise<DictIndex> {
    const gzBytes = base64ToUint8(DANBOORU_DICT_GZ_B64);
    const stream = new Blob([gzBytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    const tsvText = await new Response(stream).text();

    const lines = tsvText.split("\n");
    const entries: DictEntry[] = [];
    const zhEntries: DictEntry[] = [];
    const artistEntries: DictEntry[] = [];
    const byName = new Map<string, DictEntry>();
    const aliasMap = new Map<string, DictEntry>();

    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (!line) continue;
        const cols = line.split("\t");
        if (cols.length < 3) continue;
        const name = cols[0]!;
        const category = Number(cols[1]) || 0;
        const postCount = Number(cols[2]) || 0;
        const zh = cols[3] ?? "";
        const aliasRaw = cols[4] ?? "";
        const aliases = aliasRaw ? aliasRaw.split(",").map((a) => a.trim()).filter(Boolean) : [];
        const entry: DictEntry = {
            name,
            category,
            postCount,
            zh,
            zhLower: zh ? zh.toLowerCase() : "",
            aliases,
            acronym: computeAcronym(name),
            noSep: name.replace(/[_\-]/g, ""),
            logScore: Math.log10(postCount + 10),
        };
        entries.push(entry);
        if (zh) zhEntries.push(entry);
        if (category === 1) artistEntries.push(entry);
        byName.set(name, entry);
        for (const al of aliases) {
            if (!byName.has(al) && !aliasMap.has(al)) {
                aliasMap.set(al, entry);
            }
        }
    }

    return {entries, zhEntries, artistEntries, byName, aliasMap};
}

function getDictIndex(): Promise<DictIndex> {
    if (!indexPromise) {
        indexPromise = loadDictIndex();
    }
    return indexPromise;
}

function setOnlineCache(key: string, val: TagValidationItem): void {
    if (onlineValidationCache.size >= MAX_ONLINE_CACHE) {
        const first = onlineValidationCache.keys().next().value;
        if (first !== undefined) onlineValidationCache.delete(first);
    }
    onlineValidationCache.set(key, val);
}

async function fetchOnlineAutocomplete(q: string, limit: number): Promise<TagSuggestionItem[]> {
    try {
        const url = `https://danbooru.donmai.us/autocomplete.json?search%5Bquery%5D=${encodeURIComponent(q)}&search%5Btype%5D=tag_query&limit=${String(limit)}`;
        const res = await fetch(url, {
            headers: {"User-Agent": "NovelAI-Studio/0.4.0", "Accept": "application/json"},
            signal: AbortSignal.timeout(2000),
        });
        if (!res.ok) return [];
        const arr = await res.json() as Array<{
            value?: string;
            antecedent?: string;
            category?: number;
            post_count?: number;
        }>;
        if (!Array.isArray(arr)) return [];
        const items: TagSuggestionItem[] = [];
        for (const row of arr) {
            const name = (row.antecedent || row.value || "").trim().toLowerCase();
            if (!name) continue;
            items.push({
                tag: name,
                displayTag: toDisplaySpace(name, false),
                zh: "",
                category: typeof row.category === "number" ? row.category : 0,
                postCount: typeof row.post_count === "number" ? row.post_count : 0,
                matchType: "online",
            });
        }
        return items;
    } catch {
        return [];
    }
}

async function validateOneOnline(norm: string, hasArtistPrefix: boolean, idx: DictIndex): Promise<TagValidationItem> {
    const cacheKey = (hasArtistPrefix ? "artist:" : "") + norm;
    const cached = onlineValidationCache.get(cacheKey);
    if (cached) return cached;

    const fallbackUnknown: TagValidationItem = {
        query: cacheKey,
        normalized: norm,
        status: "unknown",
        canonical: norm,
        displayCanonical: toDisplaySpace(norm, hasArtistPrefix),
        zh: "",
        category: hasArtistPrefix ? 1 : 0,
        postCount: 0,
        source: "online",
    };

    try {
        const url = `https://danbooru.donmai.us/tags.json?search%5Bname%5D=${encodeURIComponent(norm)}&limit=3`;
        const res = await fetch(url, {
            headers: {"User-Agent": "NovelAI-Studio/0.4.0", "Accept": "application/json"},
            signal: AbortSignal.timeout(2500),
        });
        // Non-200 (429/5xx/network) should NOT pollute cache
        if (!res.ok) {
            return fallbackUnknown;
        }
        const rows = await res.json() as Array<{
            name?: string;
            category?: number;
            post_count?: number;
            is_deprecated?: boolean;
        }>;
        if (!Array.isArray(rows)) {
            return fallbackUnknown;
        }
        const exact = rows.find((r) => r.name === norm);
        if (exact) {
            const postCount = exact.post_count ?? 0;
            const category = exact.category ?? (hasArtistPrefix ? 1 : 0);
            const localHit = idx.byName.get(norm);
            if (exact.is_deprecated) {
                const dep: TagValidationItem = {
                    query: cacheKey,
                    normalized: norm,
                    status: "deprecated",
                    canonical: norm,
                    displayCanonical: toDisplaySpace(norm, hasArtistPrefix),
                    zh: localHit?.zh ?? "",
                    category,
                    postCount,
                    source: "online",
                };
                setOnlineCache(cacheKey, dep);
                return dep;
            }
            if (postCount > 0) {
                const valid: TagValidationItem = {
                    query: cacheKey,
                    normalized: norm,
                    status: "valid",
                    canonical: norm,
                    displayCanonical: toDisplaySpace(norm, hasArtistPrefix),
                    zh: localHit?.zh ?? "",
                    category,
                    postCount,
                    source: "online",
                };
                setOnlineCache(cacheKey, valid);
                return valid;
            }
        }
        // Definitively not found on Danbooru (HTTP 200 empty or 0 posts) -> safe to cache
        setOnlineCache(cacheKey, fallbackUnknown);
        return fallbackUnknown;
    } catch {
        // Transient network / timeout failure -> do NOT cache
        return fallbackUnknown;
    }
}

export async function suggestDanbooruTags(
    rawQuery: string,
    limit = 10,
    artistOnly = false,
): Promise<TagSuggestionItem[]> {
    const trimmed = rawQuery.trim().toLowerCase();
    if (!trimmed) return [];

    const dict = await getDictIndex();
    let q = trimmed;
    let keepArtistPrefix = artistOnly;
    if (q.startsWith("artist:")) {
        keepArtistPrefix = true;
        q = q.slice("artist:".length).trim();
    }
    if (!q) return [];

    const isCjk = /[\u4e00-\u9fff]/.test(q);
    const qNorm = q.replace(/\s+/g, "_");
    const qCompact = qNorm.replace(/[_\-]/g, "");

    interface ScoredHit {
        entry: DictEntry;
        score: number;
        matchType: TagSuggestionItem["matchType"];
    }

    // Maintain a bounded top-K array instead of sorting tens of thousands of candidates
    const topK: ScoredHit[] = [];
    const maxK = Math.max(1, limit);
    let minTopScore = -Infinity;

    const pushCandidate = (entry: DictEntry, score: number, matchType: TagSuggestionItem["matchType"]) => {
        if (topK.length >= maxK && score <= minTopScore) return;
        topK.push({entry, score, matchType});
        // Keep sorted descending when small
        let j = topK.length - 1;
        while (j > 0 && topK[j]!.score > topK[j - 1]!.score) {
            const tmp = topK[j - 1]!;
            topK[j - 1] = topK[j]!;
            topK[j] = tmp;
            j -= 1;
        }
        if (topK.length > maxK) topK.pop();
        if (topK.length === maxK) {
            minTopScore = topK[maxK - 1]!.score;
        }
    };

    if (isCjk) {
        const pool = dict.zhEntries;
        for (let i = 0; i < pool.length; i += 1) {
            const e = pool[i]!;
            if (keepArtistPrefix && e.category !== 1) continue;
            const zhLower = e.zhLower;
            if (zhLower === q) {
                pushCandidate(e, 1000 + e.logScore * 10, "zh");
            } else if (zhLower.startsWith(q)) {
                pushCandidate(e, 700 + e.logScore * 10, "zh");
            } else if (zhLower.includes(q)) {
                pushCandidate(e, 450 + e.logScore * 10, "zh");
            }
        }
    } else {
        const allowAcronym = /^[a-z0-9]{1,8}$/.test(qCompact);
        const pool = keepArtistPrefix ? dict.artistEntries : dict.entries;
        const underQ = "_" + qNorm;
        const slashCompact = "/" + qCompact;
        const canNoSep = qCompact.length >= 2;
        const canContains = qNorm.length >= 2;

        for (let i = 0; i < pool.length; i += 1) {
            const e = pool[i]!;

            let matchType: TagSuggestionItem["matchType"] | null = null;
            let baseScore = 0;

            if (e.name === qNorm) {
                matchType = "exact";
                baseScore = 1500;
            } else if (e.name.startsWith(qNorm)) {
                matchType = "prefix";
                baseScore = 900;
            } else if (canNoSep && e.noSep.startsWith(qCompact)) {
                matchType = "prefix";
                baseScore = 820;
            } else if (allowAcronym && e.acronym.length > 0 && e.acronym === qCompact) {
                matchType = "acronym";
                baseScore = 880;
            } else if (allowAcronym && canNoSep && e.acronym.startsWith(qCompact)) {
                matchType = "acronym";
                baseScore = 760;
            } else if (e.aliases.length > 0 && e.aliases.some((al) => al === qNorm || al === slashCompact || al.startsWith(qNorm))) {
                matchType = "alias";
                baseScore = 740;
            } else if (canContains && e.name.includes(qNorm)) {
                matchType = "contains";
                baseScore = e.name.includes(underQ) ? 620 : 480;
            }

            if (matchType !== null) {
                const zhBonus = e.zh ? 12 : 0;
                const score = baseScore + e.logScore * 35 + zhBonus;
                pushCandidate(e, score, matchType);
            }
        }
    }

    const top = topK.map((c) => ({
        tag: c.entry.name,
        displayTag: toDisplaySpace(c.entry.name, keepArtistPrefix && c.entry.category === 1),
        zh: c.entry.zh,
        category: c.entry.category,
        postCount: c.entry.postCount,
        matchType: c.matchType,
    }));

    if (top.length === 0 && !isCjk && qNorm.length >= 2) {
        return await fetchOnlineAutocomplete(qNorm, limit);
    }

    return top;
}

export async function validateDanbooruTags(
    items: Array<{query: string; normalized: string; hasArtistPrefix: boolean}>,
    checkOnline = true,
): Promise<TagValidationItem[]> {
    const dict = await getDictIndex();
    const results: Array<TagValidationItem | null> = new Array(items.length).fill(null);
    const pendingOnline: Array<{idx: number; query: string; norm: string; hasArtistPrefix: boolean}> = [];
    let onlineBudget = checkOnline ? 4 : 0;

    for (let i = 0; i < items.length; i += 1) {
        const item = items[i]!;
        const norm = item.normalized.trim().toLowerCase();
        if (!norm) continue;

        // 1. Exact local hit
        const exact = dict.byName.get(norm);
        if (exact) {
            results[i] = {
                query: item.query,
                normalized: norm,
                status: "valid",
                canonical: exact.name,
                displayCanonical: toDisplaySpace(exact.name, item.hasArtistPrefix),
                zh: exact.zh,
                category: exact.category,
                postCount: exact.postCount,
                source: "local",
            };
            continue;
        }

        // 2. Alias hit
        const noSepNorm = norm.replace(/_/g, "");
        const aliased = dict.aliasMap.get(norm) ?? dict.aliasMap.get(noSepNorm);
        if (aliased) {
            results[i] = {
                query: item.query,
                normalized: norm,
                status: "alias",
                canonical: aliased.name,
                displayCanonical: toDisplaySpace(aliased.name, item.hasArtistPrefix),
                zh: aliased.zh,
                category: aliased.category,
                postCount: aliased.postCount,
                source: "local",
            };
            continue;
        }

        // 3. Online cache / concurrent online fallback
        const looksLikeTag = /^[a-z0-9_:\-().'!?/+*]+$/.test(norm) && norm.length <= 64 && norm.split("_").length <= 6;
        const cacheKey = (item.hasArtistPrefix ? "artist:" : "") + norm;
        const cached = onlineValidationCache.get(cacheKey);
        if (cached) {
            results[i] = {...cached, query: item.query};
            continue;
        }

        if (onlineBudget > 0 && looksLikeTag) {
            onlineBudget -= 1;
            pendingOnline.push({idx: i, query: item.query, norm, hasArtistPrefix: item.hasArtistPrefix});
            continue;
        }

        results[i] = {
            query: item.query,
            normalized: norm,
            status: "unknown",
            canonical: norm,
            displayCanonical: toDisplaySpace(norm, item.hasArtistPrefix),
            zh: "",
            category: item.hasArtistPrefix ? 1 : 0,
            postCount: 0,
            source: "local",
        };
    }

    if (pendingOnline.length > 0) {
        const resolved = await Promise.all(
            pendingOnline.map((p) => validateOneOnline(p.norm, p.hasArtistPrefix, dict)),
        );
        for (let k = 0; k < pendingOnline.length; k += 1) {
            const p = pendingOnline[k]!;
            results[p.idx] = {...resolved[k]!, query: p.query};
        }
    }

    return results.filter((r): r is TagValidationItem => r !== null);
}
