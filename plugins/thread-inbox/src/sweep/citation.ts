import type { ThreadFacts } from "./facts.js";
import type { Citation } from "./prompts.js";

const SHA = /^[0-9a-f]{7,40}$/u;

function sameSha(supplied: string, cited: string): boolean {
  return supplied.toLowerCase().startsWith(cited.toLowerCase());
}

export function citationSupported(
  facts: ThreadFacts,
  citation: Citation,
): boolean {
  switch (citation.kind) {
    case "commit": {
      if (!SHA.test(citation.value.toLowerCase())) return false;
      return facts.landed.some((commit) => sameSha(commit.sha, citation.value));
    }
    case "thread":
      return facts.laterThreads.some(
        (thread) => thread.threadId === citation.value,
      );
    case "event": {
      const seq = Number(citation.value);
      if (!Number.isInteger(seq) || seq <= 0) return false;
      return facts.events.some((event) => event.seq === seq);
    }
    case "checkout":
      return facts.paths.some((probe) => probe.path === citation.value);
  }
}
