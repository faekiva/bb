import { type BbPluginApi } from "@get-bb/plugin-sdk";
import { inboxRpcContract, toJson } from "./src/rpc.js";
import { openPluginStorage } from "./src/store/plugin-storage.js";

export default async function plugin(bb: BbPluginApi) {
  const store = openPluginStorage(bb);

  bb.rpc.register(inboxRpcContract, {
    items_list: async (query) =>
      toJson({ items: await store.listItems(query) }),
    changelog_list: async (query) =>
      toJson({ events: await store.listEvents(query) }),
  });

  bb.log.info("thread-inbox store ready");
}
