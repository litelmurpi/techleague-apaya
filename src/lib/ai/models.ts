import { createAnthropic } from "@ai-sdk/anthropic";
import { budgetedFetch, type KieCredits } from "./kie-budget";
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

const roles: AgentRole[] = ["HQ", "FINANCE", "OPS", "CREATIVE", "STAFF"];

export function createModelResolver(
  env: Environment = processEnv,
  additionalProviders: Record<string, ProviderAdapter> = {},
  /** The budget of the paid Kie models. They refuse to run without it. */
  kieCredits?: KieCredits,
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
    kie: {
      quotaDomain: "kie:default",
      model(modelId, role) {
        const apiKey = env.KIE_API_KEY?.trim();
        if (!apiKey) throw new Error("Kie model credential is missing.");
        const send = budgetedFetch(modelId, kieCredits);
        const effort = role === "HQ" ? env.KIE_HQ_EFFORT ?? "medium" : "low";
        if (effort !== "medium" && effort !== "high" && effort !== "low") throw new Error("Invalid Kie reasoning effort.");
        if (modelId === "claude-haiku-5-5") {
          return createAnthropic({
            authToken: apiKey,
            baseURL: "https://api.kie.ai/claude/v1",
            fetch: (url, init) => {
              const { system, messages, tools, model, stream } = JSON.parse(String(init?.body));
              // Kie Messages accepts user and assistant roles, so keep the trusted instructions first.
              const prompt = system?.map((block: { text: string }) => block.text).join("\n");
              return send(url, {
                ...init,
                body: JSON.stringify({
                  model, messages: prompt ? [{ role: "user", content: prompt }, ...messages] : messages,
                  tools, stream: stream ?? false, thinkingFlag: false, max_tokens: 1024,
                }),
              });
            },
          }).messages(modelId);
        }
        const path = modelId === "deepseek-v4-1-flash" ? "openai" : "codex";
        return createOpenAI({
          apiKey,
          baseURL: `https://api.kie.ai/${path}/v1`,
          fetch: (url, init) => {
            // Kie accepts a subset of Responses fields. Keep instructions in the input and use native function calls.
            const { input, tools, model, stream } = JSON.parse(String(init?.body));
            return send(url, {
              ...init,

              body: JSON.stringify({
                model, input, stream: stream ?? false, reasoning: { effort },
                ...(tools?.length ? {
                  tool_choice: "auto",
                  tools: tools.map(({ name, description, parameters }: { name: string; description: string; parameters: unknown }) =>
                    ({ type: "function", name, description, parameters })),
                } : {}),
              }),
            });
          },
        }).responses(modelId);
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
