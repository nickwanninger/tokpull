import { expect, test } from "bun:test";
import { labColor } from "./colors";
import { PROVIDER_ICONS } from "./provider-icons";
import {
  harnessIconId,
  providerForCreator,
  providerForModel,
  PROVIDERS,
  providerVariantColor,
  type ProviderId,
} from "./providers";

test("model IDs resolve to their model provider before cloud or router prefixes", () => {
  const cases: [string, ProviderId][] = [
    ["claude-opus-4.6", "anthropic"],
    ["anthropic/claude-sonnet-4-5", "anthropic"],
    ["bedrock/us.anthropic.claude-3-7-sonnet-20250219-v1:0", "anthropic"],
    ["vertex_ai/claude-3-5-sonnet", "anthropic"],
    ["gpt-5.4", "openai"],
    ["gpt-5.3-codex", "openai"],
    ["o3-mini", "openai"],
    ["o4-mini", "openai"],
    ["azure/gpt-4o", "openai"],
    ["gemini-2.5-pro", "google"],
    ["vertex_ai/gemini-2.5-flash", "google"],
    ["gemma-3-27b-it", "gemma"],
    ["grok-4", "xai"],
    ["openrouter/x-ai/grok-code-fast-1", "xai"],
    ["deepseek-r1", "deepseek"],
    ["together_ai/deepseek-ai/DeepSeek-V3", "deepseek"],
    ["llama-4-maverick", "meta"],
    ["groq/llama-3.3-70b-versatile", "meta"],
    ["mistral-large-latest", "mistral"],
    ["codestral-2501", "mistral"],
    ["qwen3-coder-480b", "qwen"],
    ["kimi-k2.5", "moonshot"],
    ["glm-4.7", "zhipu"],
    ["minimax-m1", "minimax"],
    ["command-a-03-2025", "cohere"],
    ["sonar-pro", "perplexity"],
    ["doubao-1.5-pro", "bytedance"],
    ["bedrock/amazon.nova-pro-v1:0", "amazon"],
    ["phi-4", "microsoft"],
    ["nvidia/llama-3.1-nemotron-70b", "meta"],
    ["nemotron-4-340b", "nvidia"],
    ["granite-3.3-8b", "ibm"],
    ["jamba-1.5-large", "ai21"],
    ["olmo-2-32b", "allenai"],
    ["ernie-4.5", "baidu"],
    ["hunyuan-turbo", "tencent"],
    ["step-2-16k", "stepfun"],
    ["yi-lightning", "zeroone"],
    ["hermes-3-llama", "nous"],
    ["exaone-3.5-32b", "lg"],
    ["solar-pro", "upstage"],
    ["dbrx-instruct", "databricks"],
    ["snowflake-arctic", "snowflake"],
    ["lfm-40b", "liquid"],
    ["arcee-virtuoso", "arcee"],
    ["reka-core", "reka"],
    ["mercury-coder", "inception"],
    ["mimo-7b", "xiaomi"],
    ["longcat-flash", "meituan"],
    ["falcon-3-10b", "tii"],
    ["cogito-v1-preview", "deepcogito"],
    ["baichuan-4", "baichuan"],
    ["internlm-3-8b", "internlm"],
    ["voyage-3-large", "voyage"],
    ["flux-1.1-pro", "bfl"],
    // Fallback to router/cloud prefix when the model name is custom
    ["groq/custom-model", "groq"],
    ["cerebras/custom-model", "cerebras"],
    ["azure/my-deployment", "azure"],
    ["bedrock/custom-model", "bedrock"],
    ["openrouter/auto", "openrouter"],
    ["ollama/custom", "ollama"],
  ];

  for (const [model, expected] of cases) {
    expect(providerForModel(model)?.id, model).toBe(expected);
  }
  expect(providerForModel("unknown-custom-model")).toBeUndefined();
});

test("Artificial Analysis creator names resolve to providers and colors", () => {
  const cases: [string, ProviderId][] = [
    ["Anthropic", "anthropic"],
    ["OpenAI", "openai"],
    ["Google", "google"],
    ["xAI", "xai"],
    ["DeepSeek", "deepseek"],
    ["Meta", "meta"],
    ["Mistral", "mistral"],
    ["Alibaba", "qwen"],
    ["Moonshot AI", "moonshot"],
    ["Z AI", "zhipu"],
    ["Zhipu AI", "zhipu"],
    ["MiniMax", "minimax"],
    ["Cohere", "cohere"],
    ["Perplexity", "perplexity"],
    ["ByteDance Seed", "bytedance"],
    ["Amazon", "amazon"],
    ["Microsoft Azure", "microsoft"],
    ["NVIDIA", "nvidia"],
    ["IBM", "ibm"],
    ["AI21 Labs", "ai21"],
    ["Allen Institute for AI", "allenai"],
    ["LG AI Research", "lg"],
    ["Upstage", "upstage"],
    ["Databricks", "databricks"],
    ["Snowflake", "snowflake"],
    ["Liquid AI", "liquid"],
    ["Arcee AI", "arcee"],
    ["Reka AI", "reka"],
    ["Inception", "inception"],
    ["Hugging Face", "huggingface"],
    ["Xiaomi", "xiaomi"],
    ["Meituan", "meituan"],
    ["InclusionAI", "inclusionai"],
    ["TII", "tii"],
  ];

  for (const [creator, expected] of cases) {
    expect(providerForCreator(creator)?.id, creator).toBe(expected);
    expect(labColor(creator), creator).toBe(`var(--provider-${expected})`);
  }
  expect(labColor("Some Unknown Lab")).toBe(labColor("Some Unknown Lab"));
});

test("provider variants keep brand color first and vary additional models", () => {
  const claude = PROVIDERS.anthropic;
  expect(providerVariantColor(claude, 0)).toBe("var(--provider-anthropic)");
  const variants = new Set([0, 1, 2, 3, 4].map((i) => providerVariantColor(claude, i)));
  expect(variants.size).toBe(5);
});

test("every provider has an icon SVG and light/dark CSS color tokens", async () => {
  const css = await Bun.file(new URL("../index.css", import.meta.url)).text();
  const [light, dark] = css.split(".dark {");
  expect(dark).toBeDefined();

  for (const id of Object.keys(PROVIDERS) as ProviderId[]) {
    expect(PROVIDER_ICONS[id], `missing icon for ${id}`).toContain("<svg");
    const token = `--provider-${id}:`;
    expect(light, `missing light token ${token}`).toContain(token);
    expect(dark, `missing dark token ${token}`).toContain(token);
  }
  for (const harness of ["claude", "codex", "antigravity", "opencode", "hermes"]) {
    const icon = harnessIconId(harness);
    expect(icon).toBeDefined();
    expect(PROVIDER_ICONS[icon!]).toContain("<svg");
  }
});
