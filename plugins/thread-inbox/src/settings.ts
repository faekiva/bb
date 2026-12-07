import type { PluginSettings } from "@get-bb/plugin-sdk";

export const DEFAULT_FOCUSED_MODEL = "neuralwatt/nw-flash";
export const DEFAULT_UNFOCUSED_MODEL = "neuralwatt/nw-flash-flex";
export const DEFAULT_FILING_ACTOR = "kiva";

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
  workflowSubstrateDir: {
    type: "string",
    label: "Workflow-substrate checkout",
    description:
      "Checkout holding .agents/plans and apps/workflow-substrate, where a filed Find becomes a plan task. Leave empty to look in the thread's own workspace.",
    default: "",
  },
  filingActor: {
    type: "string",
    label: "Name filed tasks are minted under",
    description:
      "The actor recorded in the workflow store when a filed Find creates a task, or passed to ws new.",
    default: DEFAULT_FILING_ACTOR,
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

export interface FilingSettingsReader {
  get(): Promise<{ workflowSubstrateDir: string; filingActor: string }>;
}

export async function readSubstrateDir(
  settings: FilingSettingsReader,
): Promise<string | null> {
  const { workflowSubstrateDir } = await settings.get();
  const trimmed = workflowSubstrateDir.trim();
  return trimmed === "" ? null : trimmed;
}

export async function readFilingSettings(
  settings: FilingSettingsReader,
): Promise<{ filingActor: string }> {
  const { filingActor } = await settings.get();
  const trimmed = filingActor.trim();
  return { filingActor: trimmed === "" ? DEFAULT_FILING_ACTOR : trimmed };
}
