import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { filingHostContract } from "./src/filing/host-contract.js";
import { filingHostHandlers } from "./src/filing/host/entry.js";
import { liveFilingHostDeps } from "./src/filing/host/live.js";
import { prHostContract } from "./src/prs/host-contract.js";
import { prHostHandlers } from "./src/prs/host/entry.js";
import { sweepHostContract } from "./src/sweep/host-contract.js";
import { sweepHostHandlers } from "./src/sweep/host/entry.js";

export default experimental_defineHostEntry({
  contract: { ...filingHostContract, ...prHostContract, ...sweepHostContract },
  handlers: {
    ...filingHostHandlers(liveFilingHostDeps),
    ...prHostHandlers(liveFilingHostDeps),
    ...sweepHostHandlers(liveFilingHostDeps),
  },
});
