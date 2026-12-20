import { env as processEnv } from "node:process";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import type { LanguageModel } from "ai";
import type { AgentKey } from "../workspace-model";

export type AgentRole = AgentKey | "STAFF";
type Model = Exclude<LanguageModel, string>;
type ProviderAdapter = {
  quotaDomain: string;
  model: (modelId: string) => Model;
};
type Environment = Record<string, string | undefined>;

export type ResolvedAgentModel = {
  role: AgentRole;
  provider: string;
  modelId: string;
  quotaDomain: string;
  model: Model;
};

const roles: AgentRole[] = ["HQ", "FINANCE", "OPS", "CREATIVE", "STAFF"];

export function createModelResolver(
  env: Environment = processEnv,
  additionalProviders: Record<string, ProviderAdapter> = {},
) {
  const providers: Record<string, ProviderAdapter> = {
    google: {
      quotaDomain: env.AI_GOOGLE_QUOTA_DOMAIN?.trim() || "google:default",
      model(modelId) {
        const apiKey = env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() || env.GEMINI_API_KEY?.trim();
        if (!apiKey) throw new Error("Google model credential is missing.");
        return createGoogleGenerativeAI({ apiKey }).languageModel(modelId);
      },
    },
    ...additionalProviders,
  };

  return (role: AgentRole, selection: "primary" | "fallback" = "primary"): ResolvedAgentModel => {
    if (!roles.includes(role)) throw new Error("Unknown agent role.");
    const variable = selection === "primary" ? `AI_${role}_MODEL` : `AI_${role}_FALLBACK_MODEL`;
    const configured = env[variable]?.trim();
    if (!configured) throw new Error(`${variable} is not configured.`);

    const separator = configured.indexOf(":");
    const provider = configured.slice(0, separator);
    const modelId = configured.slice(separator + 1).trim();
    if (separator < 1 || !modelId || !Object.hasOwn(providers, provider)) {
      throw new Error(`${variable} must select a registered provider and model.`);
    }
    const adapter = providers[provider];
    return { role, provider, modelId, quotaDomain: adapter.quotaDomain, model: adapter.model(modelId) };
  };
}
