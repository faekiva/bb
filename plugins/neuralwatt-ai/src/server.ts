import type {
  BbPluginApi,
  PluginAiServiceDeclaration,
  PluginAiServiceStatus,
} from "@get-bb/plugin-sdk";

export const NEURALWATT_SERVICE_ID = "neuralwatt";
export const NEURALWATT_BASE_URL = "https://api.neuralwatt.com/v1";
export const NEURALWATT_DEFAULT_MODEL = "nw-flash";
export const NEURALWATT_MAX_TOKENS = 64;
export const NEURALWATT_MISSING_KEY_MESSAGE =
  "Set NEURALWATT_API_KEY in the environment bb runs in";
const NEURALWATT_ERROR_BODY_MAX = 300;

interface ChatCompletionBody {
  choices?: { message?: { content?: unknown } }[];
}

export interface NeuralwattServiceArgs {
  env: NodeJS.ProcessEnv;
  fetchImpl: typeof fetch;
}

function readEnv(env: NodeJS.ProcessEnv, name: string): string | null {
  const value = env[name]?.trim();
  return value === undefined || value.length === 0 ? null : value;
}

export function createNeuralwattService(
  args: NeuralwattServiceArgs,
): PluginAiServiceDeclaration {
  const model = (): string =>
    readEnv(args.env, "NEURALWATT_MODEL") ?? NEURALWATT_DEFAULT_MODEL;

  const status = async (): Promise<PluginAiServiceStatus> =>
    readEnv(args.env, "NEURALWATT_API_KEY") === null
      ? { ready: false, message: NEURALWATT_MISSING_KEY_MESSAGE }
      : { ready: true };

  return {
    id: NEURALWATT_SERVICE_ID,
    displayName: "Neuralwatt",
    async complete(prompt, { signal }) {
      const key = readEnv(args.env, "NEURALWATT_API_KEY");
      if (key === null) {
        throw new Error(NEURALWATT_MISSING_KEY_MESSAGE);
      }
      const response = await args.fetchImpl(
        `${NEURALWATT_BASE_URL}/chat/completions`,
        {
          method: "POST",
          signal,
          headers: {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
            referer: "https://pi.dev",
          },
          body: JSON.stringify({
            model: model(),
            max_tokens: NEURALWATT_MAX_TOKENS,
            reasoning_effort: "none",
            messages: [{ role: "user", content: prompt }],
          }),
        },
      );
      if (!response.ok) {
        const detail = (await response.text())
          .slice(0, NEURALWATT_ERROR_BODY_MAX)
          .trim();
        const suffix = detail.length > 0 ? `: ${detail}` : "";
        throw new Error(`Neuralwatt replied ${response.status}${suffix}`);
      }
      const body = (await response.json()) as ChatCompletionBody;
      const content = body.choices?.[0]?.message?.content;
      if (typeof content !== "string" || content.trim().length === 0) {
        throw new Error(`Neuralwatt model ${model()} returned no text`);
      }
      return content;
    },
    status,
  };
}

export default function plugin(bb: BbPluginApi): void {
  bb.experimental_aiServices.register(
    createNeuralwattService({ env: process.env, fetchImpl: fetch }),
  );
}
