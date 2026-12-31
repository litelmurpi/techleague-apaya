import { budgetedFetch, type AdaptionCredits } from "./adaption-budget";
import { env as processEnv } from "node:process";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";
import type { AgentKey } from "../workspace-model";

export type AgentRole = AgentKey | "STAFF";
type Model = Exclude<LanguageModel, string>;
type ProviderAdapter = {
  quotaDomain: string;
  model: (modelId: string, role: AgentRole) => Model;
};
type Environment = Record<string, string | undefined>;

export type ResolvedAgentModel = {
  role: AgentRole;
  provider: string;
  modelId: string;
  quotaDomain: string;
  model: Model;
};

/** The models that reason. "low" and "high" are the levels DeepSeek and Qwen4 share; other models may refuse the field. */
const REASONING = /^(glm|deepseek|qwen4)-/;

const roles: AgentRole[] = ["HQ", "FINANCE", "OPS", "CREATIVE", "STAFF"];

export function createModelResolver(
  env: Environment = processEnv,
  additionalProviders: Record<string, ProviderAdapter> = {},
  /** The budget of the paid Adaption models. They refuse to run without it. */
  adaptionCredits?: AdaptionCredits,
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
    adaption: {
      quotaDomain: "adaption:default",
      model(modelId, role) {
        const apiKey = env.ADAPTION_API_KEY?.trim();
        if (!apiKey) throw new Error("Adaption model credential is missing.");
        const send = budgetedFetch(modelId, adaptionCredits);
        const effort = role === "HQ" ? env.ADAPTION_HQ_EFFORT?.trim() || "low" : "low";
        if (effort !== "low" && effort !== "high") throw new Error("Invalid Adaption reasoning effort.");
        // Every agent takes one step, so no earlier reasoning has to be sent back to GLM or DeepSeek.
        return createOpenAI({
          apiKey,
          baseURL: "https://api.prod.adaptionlabs.ai/api/v1",
          fetch: (url, init) =>
            send(url, {
              ...init,
              body: JSON.stringify({
                ...JSON.parse(String(init?.body)),
                max_completion_tokens: 8192, // reasoning included; the budget counts on this limit
                ...(REASONING.test(modelId) ? { reasoning_effort: effort } : {}),
              }),
            }),
        }).chat(modelId);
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
    return { role, provider, modelId, quotaDomain: adapter.quotaDomain, model: adapter.model(modelId, role) };
  };
}
