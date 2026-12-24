import {commandServiceKey} from "@notnotype/nb-plugin-sdk/commands";
import {OPEN_VIEW_COMMAND, view} from "@notnotype/nb-plugin-sdk/workbench";

import {openStudioCommand, plugin, studioProjectContract, studioServerContract} from "../shared/contracts";
import {createStudioStore} from "./studio-store";
import type {StudioBridge} from "./studio-store";

const panel = view(plugin, {
    name: "panel",
    icon: "i-lucide-sparkles",
    minimumSize: {width: 280},
    load: () => import("./StudioPanel.vue"),
});

function formatErr(res: {code: string; detail?: unknown}): string {
    if (res.code === "target-gone" || res.code === "unavailable") {
        return "当前窗口未打开作品或项目连接暂不可用";
    }
    if (res.detail && typeof res.detail === "object" && "message" in res.detail) {
        return String((res.detail as {message: unknown}).message);
    }
    return res.code;
}

export const browserPlugin = plugin.definition([
    plugin.entry({
        location: "browser",
        activationEvents: ["onStartup"],
        dependencies: [{key: commandServiceKey}],
        contributions: {panel, open: openStudioCommand},
        activate: (context) => {
            const server = context.remote.use(studioServerContract);
            const project = context.remote.use(studioProjectContract);
            const commands = context.services.require(commandServiceKey);

            const bridge: StudioBridge = {
                getState: () => server.getState({}),
                saveBundle: (bundle) => server.saveBundle(bundle),
                resetDefaultPresets: () => server.resetDefaultPresets({}),
                testConnection: (endpoint, apiKey) => server.testConnection({endpoint, apiKey}),
                generate: (input, signal) => server.generate(input, {signal, timeout: 120_000}),
                readImageChunk: (historyId, offset, length) => server.readImageChunk({historyId, offset, length}),
                markSaved: async (historyId, fileName) => {
                    await server.markSaved({historyId, fileName});
                },
                deleteHistoryItem: async (historyId) => {
                    const res = await server.deleteHistoryItem({historyId});
                    return res.ok && res.value;
                },
                clearHistory: async () => {
                    await server.clearHistory({});
                },
                suggestTags: async (query, limit, artistOnly) => {
                    const res = await server.suggestTags({query, limit, artistOnly});
                    return res.ok ? [...res.value.items] : [];
                },
                validateTags: async (items, checkOnline) => {
                    const res = await server.validateTags({items, checkOnline});
                    return res.ok ? [...res.value.items] : [];
                },
                saveCachedIllustration: async (historyId, fileName) => {
                    const res = await project.saveCachedIllustration({historyId, fileName});
                    if (!res.ok) return {ok: false, message: formatErr(res)};
                    return {ok: true, relativePath: res.value.relativePath};
                },
                saveIllustrationChunks: async (fileName, chunksBase64) => {
                    const begun = await project.beginIllustration({fileName});
                    if (!begun.ok) return {ok: false, message: formatErr(begun)};
                    const uploadId = begun.value.uploadId;
                    for (const chunkBase64 of chunksBase64) {
                        const wrote = await project.writeIllustrationChunk({uploadId, chunkBase64});
                        if (!wrote.ok) return {ok: false, message: formatErr(wrote)};
                    }
                    const committed = await project.commitIllustration({uploadId});
                    if (!committed.ok) return {ok: false, message: formatErr(committed)};
                    return {ok: true, relativePath: committed.value.relativePath};
                },
                listMarkdownFiles: async () => {
                    const res = await project.listMarkdownFiles({});
                    return res.ok ? [...res.value.files] : [];
                },
                appendImage: async (relPath, alt, fileName, title, position) => {
                    const res = await project.appendImage({relPath, alt, fileName, title, position});
                    if (!res.ok) return {ok: false, message: formatErr(res)};
                    return {ok: true, markdownLine: res.value.markdownLine};
                },
                importLegacyCharacters: async () => {
                    const res = await project.importLegacyCharacters({});
                    if (!res.ok) return {ok: false, message: formatErr(res)};
                    return {ok: true, characters: [...res.value.characters]};
                },
            };

            const store = createStudioStore(bridge);
            context.onStop(() => store.dispose());
            void store.loadInitial();

            // Subscribe to real-time server state updates (e.g. Agent tools or other windows)
            void server.events.stateChanged.subscribe(
                {},
                (payload) => {
                    void store.handleExternalStateChange(payload);
                },
                {
                    onResync: () => {
                        void store.handleExternalStateChange({kind: "all", updatedAt: new Date().toISOString()});
                    },
                },
            );

            return {
                contributions: {
                    panel: panel.implement(() => ({store})),
                    open: openStudioCommand.implement(async () => {
                        const res = await commands.execute(OPEN_VIEW_COMMAND, {viewId: panel.id});
                        return res.ok ? {ok: true, value: null} : {ok: false, code: "execution-error", reason: res.reason};
                    }),
                },
            };
        },
    }),
]);
