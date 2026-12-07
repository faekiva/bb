import type { PluginSettings } from "@get-bb/plugin-sdk";

export const DEFAULT_FOCUSED_MODEL = "neuralwatt/nw-flash";
export const DEFAULT_UNFOCUSED_MODEL = "neuralwatt/nw-flash-flex";

export const settingsDescriptors = {
  focusedModel: {
    type: "string",
    label: "Model for the thread you are viewing",
    description:
      "Extraction runs on this model when a connected bb window is showing the thread.",
    default: DEFAULT_FOCUSED_MODEL,
  },
  unfocusedModel: {
    type: "string",
    label: "Model for every other thread",
    description:
      "Extraction runs on this model when no connected window is showing the thread.",
    default: DEFAULT_UNFOCUSED_MODEL,
  },
} satisfies Parameters<PluginSettings["define"]>[0];

export interface ExtractionModels {
  focused: string;
  unfocused: string;
}

export interface ExtractionModelSettings {
  get(): Promise<{ focusedModel: string; unfocusedModel: string }>;
}

export async function readExtractionModels(
  settings: ExtractionModelSettings,
): Promise<ExtractionModels> {
  const values = await settings.get();
  return {
    focused: values.focusedModel,
    unfocused: values.unfocusedModel,
  };
}
