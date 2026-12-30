import { SemanticThreadSearch } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import { createSemanticSearch } from "./search.js";

export default definePlugin({
  provides: [SemanticThreadSearch],
  settings: {
    memoryUrl: {
      type: "string",
      label: "Memory service URL",
      description:
        "The service that keeps vectors of your Pi sessions. bb sends it your search text.",
      default: "https://memory.kiva.lgbt",
      live: true,
    },
  },
  apply(ctx) {
    const fetch = (...args: Parameters<typeof globalThis.fetch>) =>
      globalThis.fetch(...args);
    ctx.provide(
      SemanticThreadSearch,
      createSemanticSearch({
        baseUrl: () => ctx.settings.memoryUrl,
        fetch,
        log: ctx.log,
        signal: ctx.signal,
      }),
    );
  },
});
