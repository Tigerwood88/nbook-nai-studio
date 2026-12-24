import {provideRemote} from "@notnotype/nb-plugin-sdk";
import {workspaceFilesKey} from "@notnotype/nb-plugin-sdk/files";
import type {WorkspaceFiles} from "@notnotype/nb-plugin-sdk/files";

import {plugin, studioProjectContract} from "../shared/contracts";
import type {CharacterPreset} from "../shared/contracts";

const PROJECT_SCHEME = "project:" + "//";
const USER_SCHEME = "user:" + "//";
const CACHE_DIR = "nai-studio-cache";

const IGNORED_DIRS = new Set([
    "node_modules",
    "dist",
    "插图",
    "upload",
    "uploads",
    "images",
    "assets",
]);

interface NodeBufferLike {
    from(input: string, encoding: "base64"): Uint8Array;
}

function base64ToBytes(b64: string): Uint8Array {
    const g = globalThis as {Buffer?: NodeBufferLike};
    if (g.Buffer) {
        const view = g.Buffer.from(b64, "base64");
        const out = new Uint8Array(view.byteLength);
        out.set(view);
        return out;
    }
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
        out[i] = bin.charCodeAt(i);
    }
    return out;
}

function joinClean(parts: ReadonlyArray<string>): string {
    return parts.map((p) => p.trim().replace(/^,+|,+$/g, "").trim()).filter(Boolean).join(", ");
}

function sanitizeFileName(raw: string): string {
    const cleaned = raw.trim().replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "");
    return cleaned || "nai";
}

function sanitizeId(raw: string): string {
    return raw.replace(/[^a-zA-Z0-9_-]/g, "");
}

async function collectMdFiles(
    files: WorkspaceFiles,
    relDir: string,
    out: string[],
    signal: AbortSignal,
    depth = 0,
): Promise<void> {
    if (depth > 8 || out.length >= 2000) return;
    const addr = relDir ? PROJECT_SCHEME + relDir : PROJECT_SCHEME;
    const listed = await files.list(addr, {signal});
    if (!listed.ok) return;
    if ("kind" in listed.value && listed.value.kind === "virtual") return;
    for (const entry of listed.value.entries) {
        if (!("kind" in entry)) continue;
        if (entry.name.startsWith(".")) continue;
        const rel = relDir ? relDir + "/" + entry.name : entry.name;
        if (entry.kind === "directory") {
            if (IGNORED_DIRS.has(entry.name)) continue;
            await collectMdFiles(files, rel, out, signal, depth + 1);
        } else if (entry.kind === "file" && entry.name.toLowerCase().endsWith(".md")) {
            out.push(rel);
        }
    }
}

function insertImageLine(text: string, mdLine: string, position: "end" | "after-h1"): string {
    if (position === "after-h1") {
        // Skip optional YAML frontmatter at top of file
        const lines = text.split(/\r?\n/);
        let startIdx = 0;
        if (lines[0]?.trim() === "---") {
            for (let i = 1; i < lines.length; i += 1) {
                if (lines[i]?.trim() === "---") {
                    startIdx = i + 1;
                    break;
                }
            }
        }
        for (let i = startIdx; i < lines.length; i += 1) {
            if (/^#\s+\S/.test(lines[i]!)) {
                const before = lines.slice(0, i + 1).join("\n");
                const after = lines.slice(i + 1).join("\n").replace(/^\n+/, "");
                return after
                    ? before + "\n\n" + mdLine + "\n\n" + after
                    : before + "\n\n" + mdLine + "\n";
            }
        }
    }
    const trimmedEnd = text.replace(/\s+$/, "");
    return trimmedEnd ? trimmedEnd + "\n\n" + mdLine + "\n" : mdLine + "\n";
}

export const projectPlugin = plugin.definition([
    plugin.entry({
        location: "project",
        dependencies: [{key: workspaceFilesKey}],
        remoteProvides: [studioProjectContract],
        activate: async (context) => {
            const files = context.services.require(workspaceFilesKey);
            const uploads = new Map<string, {fileName: string; chunks: Uint8Array[]; totalBytes: number}>();
            context.onStop(() => uploads.clear());

            return {
                remote: [
                    provideRemote(studioProjectContract, () => ({
                        methods: {
                            saveCachedIllustration: async ({historyId, fileName}, {ok, fail, signal}) => {
                                const safeId = sanitizeId(historyId);
                                if (!safeId) return fail("file-failed", {message: "无效的历史缓存 ID"});
                                const cached = await files.read(USER_SCHEME + CACHE_DIR + "/" + safeId + ".png", {signal});
                                if (!cached.ok) {
                                    return fail("file-failed", {message: "读取缓存失败：" + cached.code});
                                }
                                const safeName = sanitizeFileName(fileName.replace(/\.png$/i, "")) + ".png";
                                const target = PROJECT_SCHEME + "插图/" + safeName;
                                const written = await files.stage(target, async (sink) => {
                                    await sink.write(cached.value.bytes);
                                }, {expect: "any", createParents: true, signal});
                                if (!written.ok) {
                                    return fail("file-failed", {message: written.code + ": " + written.detail});
                                }
                                return ok({relativePath: "插图/" + safeName});
                            },
                            beginIllustration: async ({fileName}, {ok}) => {
                                const uploadId = crypto.randomUUID();
                                const safeName = sanitizeFileName(fileName.replace(/\.png$/i, "")) + ".png";
                                uploads.set(uploadId, {fileName: safeName, chunks: [], totalBytes: 0});
                                return ok({uploadId});
                            },
                            writeIllustrationChunk: async ({uploadId, chunkBase64}, {ok, fail}) => {
                                const session = uploads.get(uploadId);
                                if (!session) return fail("file-failed", {message: "上传会话不存在或已过期"});
                                const chunk = base64ToBytes(chunkBase64);
                                session.chunks.push(chunk);
                                session.totalBytes += chunk.byteLength;
                                return ok({receivedBytes: session.totalBytes});
                            },
                            commitIllustration: async ({uploadId}, {ok, fail, signal}) => {
                                const session = uploads.get(uploadId);
                                if (!session) return fail("file-failed", {message: "上传会话不存在或已过期"});
                                uploads.delete(uploadId);
                                const merged = new Uint8Array(session.totalBytes);
                                let pos = 0;
                                for (const ch of session.chunks) {
                                    merged.set(ch, pos);
                                    pos += ch.byteLength;
                                }
                                const target = PROJECT_SCHEME + "插图/" + session.fileName;
                                const written = await files.stage(target, async (sink) => {
                                    await sink.write(merged);
                                }, {expect: "any", createParents: true, signal});
                                if (!written.ok) {
                                    return fail("file-failed", {message: written.code + ": " + written.detail});
                                }
                                return ok({relativePath: "插图/" + session.fileName});
                            },
                            listMarkdownFiles: async (_input, {ok, signal}) => {
                                const found: string[] = [];
                                await collectMdFiles(files, "", found, signal);
                                found.sort((a, b) => a.localeCompare(b, "zh-CN"));
                                return ok({files: found});
                            },
                            appendImage: async ({relPath, alt, fileName, title, position}, {ok, fail, signal}) => {
                                const cleanRel = relPath.replace(/^\/+/, "");
                                const depth = Math.max(0, cleanRel.split("/").length - 1);
                                const prefix = "../".repeat(depth);
                                const safeAlt = alt.trim() || "NovelAI 生成图片";
                                const safeTitle = title.trim().replace(/"/g, "'");
                                const mdLine = safeTitle
                                    ? "![" + safeAlt + "](" + prefix + "插图/" + fileName + ' "' + safeTitle + '")'
                                    : "![" + safeAlt + "](" + prefix + "插图/" + fileName + ")";
                                const posMode = position ?? "end";
                                const updated = await files.update(
                                    PROJECT_SCHEME + cleanRel,
                                    (text) => insertImageLine(text, mdLine, posMode),
                                    {signal},
                                );
                                if (!updated.ok) {
                                    return fail("file-failed", {message: updated.code + ": " + updated.detail});
                                }
                                return ok({markdownLine: mdLine});
                            },
                            importLegacyCharacters: async (_input, {ok, signal}) => {
                                const baseDir = ".nbook/text-to-image/character-groups/default";
                                const listed = await files.list(PROJECT_SCHEME + baseDir, {signal});
                                if (!listed.ok || ("kind" in listed.value && listed.value.kind === "virtual")) return ok({characters: []});
                                const chars: CharacterPreset[] = [];
                                for (const entry of listed.value.entries) {
                                    if (!("kind" in entry) || entry.kind !== "directory") continue;
                                    const sub = await files.list(PROJECT_SCHEME + baseDir + "/" + entry.name, {signal});
                                    if (!sub.ok || ("kind" in sub.value && sub.value.kind === "virtual")) continue;
                                    const vFile = sub.value.entries.find((f) => "kind" in f && f.kind === "file" && f.name.startsWith("visual-") && f.name.endsWith(".json"));
                                    if (!vFile) continue;
                                    const raw = await files.read(PROJECT_SCHEME + baseDir + "/" + entry.name + "/" + vFile.name, {signal});
                                    if (!raw.ok) continue;
                                    try {
                                        const parsed = JSON.parse(new TextDecoder().decode(raw.value.bytes)) as {
                                            characterId?: string;
                                            character?: Record<string, string>;
                                            outfits?: Array<Record<string, string>>;
                                        };
                                        const c = parsed.character ?? {};
                                        const cid = parsed.characterId ?? entry.name;
                                        chars.push({
                                            id: cid,
                                            cnName: c.cnName ?? entry.name,
                                            enName: c.enName ?? entry.name,
                                            traits: joinClean([c.triggerWords ?? "", c.profileTraits ?? ""]),
                                            negativePrompt: c.negativePrompt ?? "",
                                            outfits: (parsed.outfits ?? []).map((o) => ({
                                                name: o.cnName || o.enName || "服装",
                                                tags: joinClean([o.upper ?? "", o.lower ?? ""]),
                                            })),
                                        });
                                    } catch {
                                        // ignore malformed json
                                    }
                                }
                                return ok({characters: chars});
                            },
                        },
                    })),
                ],
            };
        },
    }),
]);
