// Pi Roam ships its built-in plugins as source and exports only their contracts. vite.config.ts resolves
// `pi-roam-plugins/*` to those sources; these are the parts without ties to Pi: of its model picker, and Radius's symbol.

declare module "pi-roam-plugins/providers/model-list.ts" {
  export type ModelInfo = {
    readonly model: string;
    readonly name: string;
    readonly reasoning: boolean;
    readonly contextWindow: number;
  };
  export type ProviderRows = {
    readonly provider: string;
    readonly name: string;
    readonly providerName: string;
    readonly models: ReadonlyArray<ModelInfo>;
  };
  export type ListedModel = {
    readonly key: string;
    readonly provider: string;
    readonly providerLabel: string;
    readonly info: ModelInfo;
  };
  export type ModelGroup = {
    readonly provider: string;
    readonly providerLabel: string;
    readonly models: ReadonlyArray<ListedModel>;
  };
  export function listedProviders(rows: ReadonlyArray<ProviderRows>): ReadonlyArray<ModelGroup>;
  export function rankedModels(
    groups: ReadonlyArray<ModelGroup>,
    query: string,
  ): ReadonlyArray<ListedModel> | undefined;
}

declare module "pi-roam-plugins/radius/radius-symbol.tsx" {
  import type { ReactNode } from "react";
  export function RadiusSymbol(): ReactNode;
}
