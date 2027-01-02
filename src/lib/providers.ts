// AI model provider metadata, colors, and name matching.
//
// Each provider has a CSS color token (`--provider-*`) defined in index.css
// with light and dark theme values. Models from the same provider share its
// color family while keeping distinct shades in charts.

export type ProviderId =
  | "anthropic"
  | "openai"
  | "google"
  | "gemma"
  | "xai"
  | "deepseek"
  | "meta"
  | "mistral"
  | "qwen"
  | "alibaba"
  | "moonshot"
  | "zhipu"
  | "minimax"
  | "cohere"
  | "perplexity"
  | "bytedance"
  | "amazon"
  | "bedrock"
  | "microsoft"
  | "azure"
  | "nvidia"
  | "ibm"
  | "ai21"
  | "allenai"
  | "baidu"
  | "tencent"
  | "stepfun"
  | "zeroone"
  | "nous"
  | "lg"
  | "upstage"
  | "databricks"
  | "snowflake"
  | "liquid"
  | "arcee"
  | "reka"
  | "inception"
  | "huggingface"
  | "apple"
  | "xiaomi"
  | "meituan"
  | "inclusionai"
  | "tii"
  | "deepcogito"
  | "essentialai"
  | "kwaipilot"
  | "reflection"
  | "baichuan"
  | "internlm"
  | "sensenova"
  | "iflytek"
  | "inflection"
  | "stability"
  | "bfl"
  | "voyage"
  | "jina"
  | "elevenlabs"
  | "yandex"
  | "alephalpha"
  | "groq"
  | "cerebras"
  | "together"
  | "fireworks"
  | "openrouter"
  | "ollama"
  | "cloudflare"
  | "replicate"
  | "sambanova"
  | "deepinfra"
  | "nebius"
  | "baseten"
  | "novita"
  | "hyperbolic"
  | "featherless"
  | "parasail"
  | "vercel"
  | "github"
  | "vertexai"
  | "venice"
  | "fal"
  | "friendli"
  | "lepton"
  | "anyscale"
  | "lambda";

export type HarnessIconId = "claudecode" | "codex" | "antigravity" | "opencode" | "hermes";

export type IconId = ProviderId | HarnessIconId;

export interface Provider {
  id: ProviderId;
  name: string;
  color: string;
  /** True when the SVG uses currentColor and should be tinted with a brand or ink color. */
  monochrome?: boolean;
  /** True when monochrome icons should follow text ink (black/white) rather than chart hue. */
  inkIcon?: boolean;
}

const provider = (
  id: ProviderId,
  name: string,
  options?: { monochrome?: boolean; inkIcon?: boolean },
): [ProviderId, Provider] => [
  id,
  { id, name, color: `var(--provider-${id})`, ...options },
];

export const PROVIDERS: Record<ProviderId, Provider> = Object.fromEntries([
  provider("anthropic", "Anthropic"),
  provider("openai", "OpenAI", { monochrome: true }),
  provider("google", "Google"),
  provider("gemma", "Gemma"),
  provider("xai", "xAI", { monochrome: true, inkIcon: true }),
  provider("deepseek", "DeepSeek"),
  provider("meta", "Meta"),
  provider("mistral", "Mistral"),
  provider("qwen", "Qwen"),
  provider("alibaba", "Alibaba"),
  provider("moonshot", "Moonshot AI"),
  provider("zhipu", "Zhipu AI"),
  provider("minimax", "MiniMax"),
  provider("cohere", "Cohere"),
  provider("perplexity", "Perplexity"),
  provider("bytedance", "ByteDance"),
  provider("amazon", "Amazon"),
  provider("bedrock", "AWS Bedrock"),
  provider("microsoft", "Microsoft"),
  provider("azure", "Azure"),
  provider("nvidia", "NVIDIA"),
  provider("ibm", "IBM", { monochrome: true }),
  provider("ai21", "AI21 Labs", { monochrome: true }),
  provider("allenai", "AllenAI"),
  provider("baidu", "Baidu"),
  provider("tencent", "Tencent"),
  provider("stepfun", "StepFun"),
  provider("zeroone", "01.AI"),
  provider("nous", "Nous Research", { monochrome: true }),
  provider("lg", "LG AI Research"),
  provider("upstage", "Upstage"),
  provider("databricks", "Databricks"),
  provider("snowflake", "Snowflake"),
  provider("liquid", "Liquid AI", { monochrome: true }),
  provider("arcee", "Arcee AI"),
  provider("reka", "Reka", { monochrome: true }),
  provider("inception", "Inception", { monochrome: true }),
  provider("huggingface", "Hugging Face"),
  provider("apple", "Apple", { monochrome: true, inkIcon: true }),
  provider("xiaomi", "Xiaomi", { monochrome: true }),
  provider("meituan", "Meituan"),
  provider("inclusionai", "InclusionAI"),
  provider("tii", "TII"),
  provider("deepcogito", "Deep Cogito"),
  provider("essentialai", "Essential AI"),
  provider("kwaipilot", "KwaiKAT"),
  provider("reflection", "Reflection", { monochrome: true }),
  provider("baichuan", "Baichuan"),
  provider("internlm", "InternLM"),
  provider("sensenova", "SenseNova"),
  provider("iflytek", "iFlytek"),
  provider("inflection", "Inflection", { monochrome: true }),
  provider("stability", "Stability AI"),
  provider("bfl", "Black Forest Labs", { monochrome: true, inkIcon: true }),
  provider("voyage", "Voyage AI", { monochrome: true }),
  provider("jina", "Jina AI", { monochrome: true }),
  provider("elevenlabs", "ElevenLabs", { monochrome: true, inkIcon: true }),
  provider("yandex", "Yandex", { monochrome: true }),
  provider("alephalpha", "Aleph Alpha", { monochrome: true }),
  provider("groq", "Groq", { monochrome: true }),
  provider("cerebras", "Cerebras"),
  provider("together", "Together AI"),
  provider("fireworks", "Fireworks AI"),
  provider("openrouter", "OpenRouter", { monochrome: true }),
  provider("ollama", "Ollama", { monochrome: true, inkIcon: true }),
  provider("cloudflare", "Cloudflare"),
  provider("replicate", "Replicate", { monochrome: true, inkIcon: true }),
  provider("sambanova", "SambaNova"),
  provider("deepinfra", "DeepInfra"),
  provider("nebius", "Nebius", { monochrome: true }),
  provider("baseten", "Baseten", { monochrome: true }),
  provider("novita", "Novita"),
  provider("hyperbolic", "Hyperbolic"),
  provider("featherless", "Featherless"),
  provider("parasail", "Parasail", { monochrome: true }),
  provider("vercel", "Vercel", { monochrome: true, inkIcon: true }),
  provider("github", "GitHub", { monochrome: true, inkIcon: true }),
  provider("vertexai", "Vertex AI"),
  provider("venice", "Venice"),
  provider("fal", "fal"),
  provider("friendli", "Friendli", { monochrome: true }),
  provider("lepton", "Lepton AI"),
  provider("anyscale", "Anyscale"),
  provider("lambda", "Lambda", { monochrome: true }),
]) as Record<ProviderId, Provider>;

// Match model families on the leaf segment first so cloud-wrapped IDs like
// `bedrock/us.anthropic.claude-3-7-sonnet` or `openrouter/x-ai/grok-4` get the
// model maker's icon and color.
const MODEL_FAMILY_RULES: [RegExp, ProviderId][] = [
  [/^claude\b|(^|[./_-])claude[-._\d]/, "anthropic"],
  [/^(gpt|chatgpt|codex|o[134]($|[-._\d])|davinci|babbage|curie|ada|whisper|tts-|dall-e|sora|text-embedding-|omni-moderation|computer-use)/, "openai"],
  [/^gemini\b|(^|[./_-])gemini[-._\d]|^(learnlm|imagen|veo|palm|text-bison|chat-bison|code-bison|embedding-gecko)/, "google"],
  [/^gemma\b|(^|[./_-])gemma[-._\d]/, "gemma"],
  [/^grok\b|(^|[./_-])grok[-._\d]/, "xai"],
  [/^deepseek\b|(^|[./_-])deepseek[-._\d]/, "deepseek"],
  [/^(meta-)?llama\b|(^|[./_-])llama[-._\d]|^code-?llama/, "meta"],
  [/^(mistral|mixtral|ministral|codestral|devstral|pixtral|magistral|voxtral|mathstral|open-mistral|open-mixtral)/, "mistral"],
  [/^(qwen|qwq|qvq|wan\d)/, "qwen"],
  [/^(kimi|moonshot)\b|(^|[./_-])(kimi|moonshot)[-._\d]/, "moonshot"],
  [/^(glm|chatglm|codegeex|cogview|cogvideo|autoglm)/, "zhipu"],
  [/^(minimax|abab\d)/, "minimax"],
  [/^(command|c4ai-command|aya-|embed-(english|multilingual)|rerank-(english|multilingual))/, "cohere"],
  [/^(sonar|r1-1776|pplx-)/, "perplexity"],
  [/^(doubao|seed-|ui-tars)/, "bytedance"],
  [/^(amazon\.|nova-|titan-)/, "amazon"],
  [/^(phi-|mai-|orca-)/, "microsoft"],
  [/^(nemotron|llama-.*nemotron|nv-embed|parakeet|cosmos-)/, "nvidia"],
  [/^granite\b|(^|[./_-])granite[-._\d]/, "ibm"],
  [/^(jamba|j2-|jurassic)/, "ai21"],
  [/^(olmo|molmo|tulu)/, "allenai"],
  [/^(ernie|wenxin)/, "baidu"],
  [/^hunyuan/, "tencent"],
  [/^step[-._\d]/, "stepfun"],
  [/^yi[-._\d]/, "zeroone"],
  [/^(hermes|deephermes|nous-)/, "nous"],
  [/^exaone/, "lg"],
  [/^solar[-._\d]/, "upstage"],
  [/^dbrx/, "databricks"],
  [/^(snowflake-)?arctic/, "snowflake"],
  [/^(lfm|liquid)/, "liquid"],
  [/^(arcee|virtuoso|trinity|caller|spotlight)/, "arcee"],
  [/^reka/, "reka"],
  [/^mercury/, "inception"],
  [/^(mimo|xiaomi)/, "xiaomi"],
  [/^longcat/, "meituan"],
  [/^(ling|ring|bailing)-/, "inclusionai"],
  [/^falcon/, "tii"],
  [/^cogito/, "deepcogito"],
  [/^rnj-/, "essentialai"],
  [/^(kat-|kwaipilot|kwaikat)/, "kwaipilot"],
  [/^reflection/, "reflection"],
  [/^baichuan/, "baichuan"],
  [/^intern(lm|vl)/, "internlm"],
  [/^sensenova/, "sensenova"],
  [/^spark[-._\d]/, "iflytek"],
  [/^inflection/, "inflection"],
  [/^(stable-|sd3|sdxl)/, "stability"],
  [/^flux[-._\d]/, "bfl"],
  [/^voyage/, "voyage"],
  [/^jina-/, "jina"],
  [/^(eleven_|scribe_)/, "elevenlabs"],
  [/^yandex/, "yandex"],
  [/^luminous/, "alephalpha"],
  [/^(smollm|zephyr|starcoder)/, "huggingface"],
];

// Provider prefixes in LiteLLM / router / cloud model IDs.
const PREFIX_PROVIDERS: [string, ProviderId][] = [
  ["anthropic", "anthropic"],
  ["claude", "anthropic"],
  ["openai", "openai"],
  ["chatgpt", "openai"],
  ["google", "google"],
  ["gemini", "google"],
  ["gemma", "gemma"],
  ["xai", "xai"],
  ["x-ai", "xai"],
  ["grok", "xai"],
  ["deepseek", "deepseek"],
  ["deepseek-ai", "deepseek"],
  ["meta", "meta"],
  ["meta-llama", "meta"],
  ["mistral", "mistral"],
  ["mistralai", "mistral"],
  ["qwen", "qwen"],
  ["alibaba", "alibaba"],
  ["dashscope", "alibaba"],
  ["moonshot", "moonshot"],
  ["moonshotai", "moonshot"],
  ["kimi", "moonshot"],
  ["zhipu", "zhipu"],
  ["zhipuai", "zhipu"],
  ["zai", "zhipu"],
  ["z-ai", "zhipu"],
  ["minimax", "minimax"],
  ["cohere", "cohere"],
  ["cohere_chat", "cohere"],
  ["perplexity", "perplexity"],
  ["bytedance", "bytedance"],
  ["volcengine", "bytedance"],
  ["amazon", "amazon"],
  ["aws", "amazon"],
  ["bedrock", "bedrock"],
  ["bedrock_converse", "bedrock"],
  ["microsoft", "microsoft"],
  ["azure", "azure"],
  ["azure_ai", "azure"],
  ["nvidia", "nvidia"],
  ["nvidia_nim", "nvidia"],
  ["ibm", "ibm"],
  ["watsonx", "ibm"],
  ["ai21", "ai21"],
  ["allenai", "allenai"],
  ["baidu", "baidu"],
  ["qianfan", "baidu"],
  ["tencent", "tencent"],
  ["stepfun", "stepfun"],
  ["01-ai", "zeroone"],
  ["zeroone", "zeroone"],
  ["nous", "nous"],
  ["nousresearch", "nous"],
  ["lgai", "lg"],
  ["upstage", "upstage"],
  ["databricks", "databricks"],
  ["snowflake", "snowflake"],
  ["liquid", "liquid"],
  ["arcee", "arcee"],
  ["arcee-ai", "arcee"],
  ["reka", "reka"],
  ["inception", "inception"],
  ["huggingface", "huggingface"],
  ["hf", "huggingface"],
  ["apple", "apple"],
  ["xiaomi", "xiaomi"],
  ["meituan", "meituan"],
  ["inclusionai", "inclusionai"],
  ["antgroup", "inclusionai"],
  ["tiiuae", "tii"],
  ["deepcogito", "deepcogito"],
  ["essentialai", "essentialai"],
  ["kwaipilot", "kwaipilot"],
  ["baichuan", "baichuan"],
  ["internlm", "internlm"],
  ["sensenova", "sensenova"],
  ["spark", "iflytek"],
  ["inflection", "inflection"],
  ["stability", "stability"],
  ["black-forest-labs", "bfl"],
  ["voyage", "voyage"],
  ["jina", "jina"],
  ["jina_ai", "jina"],
  ["elevenlabs", "elevenlabs"],
  ["yandex", "yandex"],
  ["aleph_alpha", "alephalpha"],
  ["groq", "groq"],
  ["cerebras", "cerebras"],
  ["together", "together"],
  ["together_ai", "together"],
  ["fireworks", "fireworks"],
  ["fireworks_ai", "fireworks"],
  ["openrouter", "openrouter"],
  ["ollama", "ollama"],
  ["ollama_chat", "ollama"],
  ["cloudflare", "cloudflare"],
  ["replicate", "replicate"],
  ["sambanova", "sambanova"],
  ["deepinfra", "deepinfra"],
  ["nebius", "nebius"],
  ["baseten", "baseten"],
  ["novita", "novita"],
  ["hyperbolic", "hyperbolic"],
  ["featherless", "featherless"],
  ["featherless_ai", "featherless"],
  ["parasail", "parasail"],
  ["vercel", "vercel"],
  ["vercel_ai_gateway", "vercel"],
  ["github", "github"],
  ["github_copilot", "github"],
  ["vertex_ai", "vertexai"],
  ["vertex_ai_beta", "vertexai"],
  ["venice", "venice"],
  ["fal", "fal"],
  ["fal_ai", "fal"],
  ["friendliai", "friendli"],
  ["lepton", "lepton"],
  ["anyscale", "anyscale"],
  ["lambda", "lambda"],
  ["lambda_ai", "lambda"],
];

const PREFIX_MAP = new Map<string, ProviderId>(PREFIX_PROVIDERS);

// Artificial Analysis creator names -> provider ID.
const CREATOR_RULES: [RegExp, ProviderId][] = [
  [/\banthropic\b|\bclaude\b/, "anthropic"],
  [/\bopenai\b/, "openai"],
  [/\bgoogle\b|\bdeepmind\b|\bgemini\b/, "google"],
  [/\bxai\b|\bx\.ai\b|\bgrok\b/, "xai"],
  [/\bdeepseek\b/, "deepseek"],
  [/\bmeta\b/, "meta"],
  [/\bmistral\b/, "mistral"],
  [/\bqwen\b/, "qwen"],
  [/\balibaba\b/, "qwen"],
  [/\bmoonshot\b|\bkimi\b/, "moonshot"],
  [/\bzhipu\b|\bz[\s.]?ai\b|\bglm\b/, "zhipu"],
  [/\bminimax\b/, "minimax"],
  [/\bcohere\b/, "cohere"],
  [/\bperplexity\b/, "perplexity"],
  [/\bbytedance\b|\bdoubao\b/, "bytedance"],
  [/\bamazon\b|\baws\b/, "amazon"],
  [/\bmicrosoft\b|\bazure\b/, "microsoft"],
  [/\bnvidia\b/, "nvidia"],
  [/\bibm\b/, "ibm"],
  [/\bai21\b/, "ai21"],
  [/\ballen\b|\bai2\b|\ballenai\b/, "allenai"],
  [/\bbaidu\b|\bernie\b/, "baidu"],
  [/\btencent\b|\bhunyuan\b/, "tencent"],
  [/\bstepfun\b/, "stepfun"],
  [/01\.?ai|\bzero\s*one\b/, "zeroone"],
  [/\bnous\b/, "nous"],
  [/\blg\b|\bexaone\b/, "lg"],
  [/\bupstage\b/, "upstage"],
  [/\bdatabricks\b/, "databricks"],
  [/\bsnowflake\b/, "snowflake"],
  [/\bliquid\b/, "liquid"],
  [/\barcee\b/, "arcee"],
  [/\breka\b/, "reka"],
  [/\binception\b/, "inception"],
  [/\bhugging\s*face\b/, "huggingface"],
  [/\bapple\b/, "apple"],
  [/\bxiaomi\b/, "xiaomi"],
  [/\bmeituan\b|\blongcat\b/, "meituan"],
  [/\binclusion\s*ai\b|\bant\s*group\b/, "inclusionai"],
  [/\btii\b|technology innovation institute/, "tii"],
  [/\bcogito\b/, "deepcogito"],
  [/\bessential\s*ai\b/, "essentialai"],
  [/\bkwai|\bkuaishou\b/, "kwaipilot"],
  [/\breflection\b/, "reflection"],
  [/\bbaichuan\b/, "baichuan"],
  [/\binternlm\b|shanghai ai lab/, "internlm"],
  [/\bsensetime\b|\bsensenova\b/, "sensenova"],
  [/\biflytek\b/, "iflytek"],
  [/\binflection\b/, "inflection"],
  [/\bstability\b/, "stability"],
  [/black forest labs/, "bfl"],
  [/\bvoyage\b/, "voyage"],
  [/\bjina\b/, "jina"],
  [/\belevenlabs\b/, "elevenlabs"],
  [/\byandex\b/, "yandex"],
  [/\baleph\s*alpha\b/, "alephalpha"],
  [/\bgroq\b/, "groq"],
  [/\bcerebras\b/, "cerebras"],
  [/\btogether\b/, "together"],
  [/\bfireworks\b/, "fireworks"],
  [/\bopenrouter\b/, "openrouter"],
  [/\bollama\b/, "ollama"],
  [/\bcloudflare\b/, "cloudflare"],
  [/\breplicate\b/, "replicate"],
  [/\bsambanova\b/, "sambanova"],
  [/\bdeepinfra\b/, "deepinfra"],
  [/\bnebius\b/, "nebius"],
  [/\bbaseten\b/, "baseten"],
  [/\bnovita\b/, "novita"],
  [/\bhyperbolic\b/, "hyperbolic"],
  [/\bfeatherless\b/, "featherless"],
  [/\bparasail\b/, "parasail"],
  [/\bvercel\b/, "vercel"],
  [/\bgithub\b/, "github"],
  [/\bvenice\b/, "venice"],
  [/\bfriendli\b/, "friendli"],
  [/\blepton\b/, "lepton"],
  [/\banyscale\b/, "anyscale"],
  [/\blambda\b/, "lambda"],
];

/** Strip region prefixes like `us.`, `eu.`, `global.`, `apac.` used by Bedrock. */
function stripRegionPrefix(segment: string): string {
  return segment.replace(/^(us|eu|ap|apac|global|au|ca|jp)\./, "");
}

/** Resolve the AI provider for a model ID (bare, slash-prefixed, or cloud-wrapped). */
export function providerForModel(model: string): Provider | undefined {
  const raw = model.trim().toLowerCase();
  if (!raw) return undefined;

  const segments = raw.split("/").filter(Boolean);
  const leaf = stripRegionPrefix(segments.at(-1) ?? raw);

  // 1. Check model family on the leaf segment (handles `claude-opus-4.6`, `bedrock/us.anthropic.claude-3-7-sonnet`, etc.).
  for (const [pattern, id] of MODEL_FAMILY_RULES) {
    if (pattern.test(leaf)) return PROVIDERS[id];
  }

  // 2. Check embedded dot-separated maker prefix on the leaf (e.g. `anthropic.claude-v2`, `cohere.embed-v4`).
  const dotParts = leaf.split(".");
  if (dotParts.length > 1) {
    const maker = PREFIX_MAP.get(dotParts[0]);
    if (maker) return PROVIDERS[maker];
  }

  // 3. Check inner path segments from right to left (e.g. `openrouter/anthropic/custom`, `together_ai/Qwen/model`).
  for (let i = segments.length - 2; i >= 0; i--) {
    const match = PREFIX_MAP.get(segments[i]);
    if (match) return PROVIDERS[match];
  }

  return undefined;
}

/** Resolve the AI provider for an Artificial Analysis creator name. */
export function providerForCreator(creator: string): Provider | undefined {
  const lower = creator.trim().toLowerCase();
  if (!lower) return undefined;
  for (const [pattern, id] of CREATOR_RULES) {
    if (pattern.test(lower)) return PROVIDERS[id];
  }
  const direct = PREFIX_MAP.get(lower);
  return direct ? PROVIDERS[direct] : undefined;
}

/** Map a tokpull harness name to its icon key, if one exists. */
export function harnessIconId(harness: string): HarnessIconId | undefined {
  switch (harness.toLowerCase()) {
    case "claude": return "claudecode";
    case "codex": return "codex";
    case "antigravity": return "antigravity";
    case "opencode": return "opencode";
    case "hermes": return "hermes";
    default: return undefined;
  }
}

// Distinct tints/shades of a provider color when multiple models from the same
// provider appear in one chart. Index 0 is the exact provider brand color.
const VARIANT_MIXES: ((base: string) => string)[] = [
  (base) => base,
  (base) => `color-mix(in oklch, ${base} 70%, var(--provider-tint))`,
  (base) => `color-mix(in oklch, ${base} 72%, var(--provider-shade))`,
  (base) => `color-mix(in oklch, ${base} 50%, var(--provider-tint))`,
  (base) => `color-mix(in oklch, ${base} 54%, var(--provider-shade))`,
  (base) => `color-mix(in oklch, ${base} 84%, var(--provider-tint))`,
  (base) => `color-mix(in oklch, ${base} 84%, var(--provider-shade))`,
];

/** Color for the Nth ranked model of a provider (0 = primary brand color). */
export function providerVariantColor(provider: Provider, index: number): string {
  return VARIANT_MIXES[index % VARIANT_MIXES.length](provider.color);
}
