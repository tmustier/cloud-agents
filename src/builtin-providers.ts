// Written by `npm run providers` from Pi's list of providers. test/builtin-providers.test.ts fails while it is out of date.
import type { Provider } from "@earendil-works/pi-ai";

/** What Settings shows of each provider, known without loading it. */
export const BUILTIN_SIGN_INS: ReadonlyArray<{
  provider: string;
  name: string;
  subscription?: string;
  signsIn: boolean;
  takesKey: boolean;
}> = [
  { provider: "amazon-bedrock", name: "Amazon Bedrock", signsIn: false, takesKey: true },
  { provider: "ant-ling", name: "Ant Ling", signsIn: false, takesKey: true },
  {
    provider: "anthropic",
    name: "Anthropic",
    subscription: "Anthropic (Claude Pro/Max)",
    signsIn: true,
    takesKey: true,
  },
  { provider: "azure", name: "Azure", signsIn: false, takesKey: true },
  { provider: "baseten", name: "Baseten", signsIn: false, takesKey: true },
  { provider: "cerebras", name: "Cerebras", signsIn: false, takesKey: true },
  {
    provider: "cloudflare-ai-gateway",
    name: "Cloudflare AI Gateway",
    signsIn: false,
    takesKey: true,
  },
  {
    provider: "cloudflare-workers-ai",
    name: "Cloudflare Workers AI",
    signsIn: false,
    takesKey: true,
  },
  { provider: "deepseek", name: "DeepSeek", signsIn: false, takesKey: true },
  { provider: "fireworks", name: "Fireworks", signsIn: false, takesKey: true },
  {
    provider: "github-copilot",
    name: "GitHub Copilot",
    subscription: "GitHub Copilot",
    signsIn: true,
    takesKey: true,
  },
  { provider: "google", name: "Google", signsIn: false, takesKey: true },
  { provider: "google-vertex", name: "Google Vertex AI", signsIn: false, takesKey: true },
  { provider: "groq", name: "Groq", signsIn: false, takesKey: true },
  { provider: "huggingface", name: "Hugging Face", signsIn: false, takesKey: true },
  {
    provider: "kimi-coding",
    name: "Kimi For Coding",
    subscription: "Kimi Code (subscription)",
    signsIn: true,
    takesKey: true,
  },
  {
    provider: "meta",
    name: "Meta",
    subscription: "Meta (Muse subscription)",
    signsIn: true,
    takesKey: true,
  },
  { provider: "minimax", name: "MiniMax", signsIn: false, takesKey: true },
  { provider: "minimax-cn", name: "MiniMax CN", signsIn: false, takesKey: true },
  { provider: "mistral", name: "Mistral", signsIn: false, takesKey: true },
  { provider: "moonshotai", name: "Moonshot AI", signsIn: false, takesKey: true },
  { provider: "moonshotai-cn", name: "Moonshot AI CN", signsIn: false, takesKey: true },
  { provider: "nvidia", name: "NVIDIA", signsIn: false, takesKey: true },
  {
    provider: "openai",
    name: "OpenAI",
    subscription: "OpenAI (ChatGPT subscription)",
    signsIn: true,
    takesKey: true,
  },
  {
    provider: "openai-codex",
    name: "OpenAI Codex",
    subscription: "OpenAI (ChatGPT Plus/Pro)",
    signsIn: true,
    takesKey: false,
  },
  { provider: "opencode", name: "OpenCode Zen", signsIn: false, takesKey: true },
  { provider: "opencode-go", name: "OpenCode Go", signsIn: false, takesKey: true },
  { provider: "openrouter", name: "OpenRouter", signsIn: true, takesKey: true },
  { provider: "qwen-token-plan", name: "Qwen Token Plan Team", signsIn: false, takesKey: true },
  {
    provider: "qwen-token-plan-cn",
    name: "Qwen Token Plan Team CN",
    signsIn: false,
    takesKey: true,
  },
  {
    provider: "qwen-token-plan-individual",
    name: "Qwen Token Plan Individual",
    signsIn: false,
    takesKey: true,
  },
  {
    provider: "qwen-token-plan-individual-cn",
    name: "Qwen Token Plan Individual CN",
    signsIn: false,
    takesKey: true,
  },
  { provider: "radius", name: "Radius", signsIn: true, takesKey: true },
  { provider: "together", name: "Together", signsIn: false, takesKey: true },
  { provider: "vercel-ai-gateway", name: "Vercel AI Gateway", signsIn: false, takesKey: true },
  {
    provider: "xai",
    name: "xAI",
    subscription: "xAI (Grok/X subscription)",
    signsIn: true,
    takesKey: true,
  },
  { provider: "xiaomi", name: "Xiaomi", signsIn: false, takesKey: true },
  {
    provider: "xiaomi-token-plan-ams",
    name: "Xiaomi Token Plan AMS",
    signsIn: false,
    takesKey: true,
  },
  {
    provider: "xiaomi-token-plan-cn",
    name: "Xiaomi Token Plan CN",
    signsIn: false,
    takesKey: true,
  },
  {
    provider: "xiaomi-token-plan-sgp",
    name: "Xiaomi Token Plan SGP",
    signsIn: false,
    takesKey: true,
  },
  { provider: "zai", name: "Z.AI", signsIn: false, takesKey: true },
  { provider: "zai-coding-cn", name: "Z.AI Coding CN", signsIn: false, takesKey: true },
];

/**
 * Pi's providers, each in a part of the build that loads when it is first asked for: a provider's module reads and
 * flattens its whole list of models as it loads, 1.2 MB of JSON for all of them, and a deployment uses a few.
 */
export const BUILTIN_PROVIDERS = {
  "amazon-bedrock": async () =>
    (await import("@earendil-works/pi-ai/providers/amazon-bedrock")).amazonBedrockProvider(),
  "ant-ling": async () =>
    (await import("@earendil-works/pi-ai/providers/ant-ling")).antLingProvider(),
  anthropic: async () =>
    (await import("@earendil-works/pi-ai/providers/anthropic")).anthropicProvider(),
  azure: async () => (await import("@earendil-works/pi-ai/providers/azure")).azureProvider(),
  baseten: async () => (await import("@earendil-works/pi-ai/providers/baseten")).basetenProvider(),
  cerebras: async () =>
    (await import("@earendil-works/pi-ai/providers/cerebras")).cerebrasProvider(),
  "cloudflare-ai-gateway": async () =>
    (
      await import("@earendil-works/pi-ai/providers/cloudflare-ai-gateway")
    ).cloudflareAIGatewayProvider(),
  "cloudflare-workers-ai": async () =>
    (
      await import("@earendil-works/pi-ai/providers/cloudflare-workers-ai")
    ).cloudflareWorkersAIProvider(),
  deepseek: async () =>
    (await import("@earendil-works/pi-ai/providers/deepseek")).deepseekProvider(),
  fireworks: async () =>
    (await import("@earendil-works/pi-ai/providers/fireworks")).fireworksProvider(),
  "github-copilot": async () =>
    (await import("@earendil-works/pi-ai/providers/github-copilot")).githubCopilotProvider(),
  google: async () => (await import("@earendil-works/pi-ai/providers/google")).googleProvider(),
  "google-vertex": async () =>
    (await import("@earendil-works/pi-ai/providers/google-vertex")).googleVertexProvider(),
  groq: async () => (await import("@earendil-works/pi-ai/providers/groq")).groqProvider(),
  huggingface: async () =>
    (await import("@earendil-works/pi-ai/providers/huggingface")).huggingfaceProvider(),
  "kimi-coding": async () =>
    (await import("@earendil-works/pi-ai/providers/kimi-coding")).kimiCodingProvider(),
  meta: async () => (await import("@earendil-works/pi-ai/providers/meta")).metaProvider(),
  minimax: async () => (await import("@earendil-works/pi-ai/providers/minimax")).minimaxProvider(),
  "minimax-cn": async () =>
    (await import("@earendil-works/pi-ai/providers/minimax-cn")).minimaxCnProvider(),
  mistral: async () => (await import("@earendil-works/pi-ai/providers/mistral")).mistralProvider(),
  moonshotai: async () =>
    (await import("@earendil-works/pi-ai/providers/moonshotai")).moonshotaiProvider(),
  "moonshotai-cn": async () =>
    (await import("@earendil-works/pi-ai/providers/moonshotai-cn")).moonshotaiCnProvider(),
  nvidia: async () => (await import("@earendil-works/pi-ai/providers/nvidia")).nvidiaProvider(),
  openai: async () => (await import("@earendil-works/pi-ai/providers/openai")).openaiProvider(),
  "openai-codex": async () =>
    (await import("@earendil-works/pi-ai/providers/openai-codex")).openaiCodexProvider(),
  opencode: async () =>
    (await import("@earendil-works/pi-ai/providers/opencode")).opencodeProvider(),
  "opencode-go": async () =>
    (await import("@earendil-works/pi-ai/providers/opencode-go")).opencodeGoProvider(),
  openrouter: async () =>
    (await import("@earendil-works/pi-ai/providers/openrouter")).openrouterProvider(),
  "qwen-token-plan": async () =>
    (await import("@earendil-works/pi-ai/providers/qwen-token-plan")).qwenTokenPlanProvider(),
  "qwen-token-plan-cn": async () =>
    (await import("@earendil-works/pi-ai/providers/qwen-token-plan-cn")).qwenTokenPlanCnProvider(),
  "qwen-token-plan-individual": async () =>
    (
      await import("@earendil-works/pi-ai/providers/qwen-token-plan-individual")
    ).qwenTokenPlanIndividualProvider(),
  "qwen-token-plan-individual-cn": async () =>
    (
      await import("@earendil-works/pi-ai/providers/qwen-token-plan-individual-cn")
    ).qwenTokenPlanIndividualCnProvider(),
  radius: async () => (await import("@earendil-works/pi-ai/providers/radius")).radiusProvider(),
  together: async () =>
    (await import("@earendil-works/pi-ai/providers/together")).togetherProvider(),
  "vercel-ai-gateway": async () =>
    (await import("@earendil-works/pi-ai/providers/vercel-ai-gateway")).vercelAIGatewayProvider(),
  xai: async () => (await import("@earendil-works/pi-ai/providers/xai")).xaiProvider(),
  xiaomi: async () => (await import("@earendil-works/pi-ai/providers/xiaomi")).xiaomiProvider(),
  "xiaomi-token-plan-ams": async () =>
    (
      await import("@earendil-works/pi-ai/providers/xiaomi-token-plan-ams")
    ).xiaomiTokenPlanAmsProvider(),
  "xiaomi-token-plan-cn": async () =>
    (
      await import("@earendil-works/pi-ai/providers/xiaomi-token-plan-cn")
    ).xiaomiTokenPlanCnProvider(),
  "xiaomi-token-plan-sgp": async () =>
    (
      await import("@earendil-works/pi-ai/providers/xiaomi-token-plan-sgp")
    ).xiaomiTokenPlanSgpProvider(),
  zai: async () => (await import("@earendil-works/pi-ai/providers/zai")).zaiProvider(),
  "zai-coding-cn": async () =>
    (await import("@earendil-works/pi-ai/providers/zai-coding-cn")).zaiCodingCnProvider(),
} satisfies { [id: string]: () => Promise<Provider> };
