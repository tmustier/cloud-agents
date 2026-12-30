import { Button } from "@earendil-works/elanor-react";
import { go, MODELS_PATH } from "./hooks.ts";
import { ChevronIcon, ModelsIcon } from "./icons.tsx";
import { MakerLogo } from "./maker-logo.tsx";

const STARTER_PROVIDERS: ReadonlyArray<{
  provider: string;
  name: string;
  detail: string;
}> = [
  {
    provider: "radius",
    name: "Radius",
    detail: "From the people who make Pi · No affiliation",
  },
  { provider: "anthropic", name: "Anthropic", detail: "Claude Pro/Max or API key" },
  { provider: "openai-codex", name: "OpenAI", detail: "ChatGPT Plus/Pro" },
  { provider: "antigravity", name: "Google Antigravity", detail: "Google AI plan" },
  { provider: "xai", name: "xAI", detail: "Grok/X or API key" },
  { provider: "opencode-go", name: "OpenCode Go", detail: "OpenCode Go subscription" },
];

/** Shown on `/` and `New agent` when no model providers are configured yet. */
export function ConnectModelCard({ compact = false }: { compact?: boolean }) {
  if (compact) {
    return (
      <section className="connect-model-compact" aria-label="Connect a model">
        <p className="quiet">No model connected yet.</p>
        <button type="button" className="link" onClick={() => go(MODELS_PATH)}>
          Connect a model under Models
        </button>
      </section>
    );
  }
  return (
    <section className="connect-model" aria-label="Connect a model">
      <div className="connect-model-head">
        <h2>Connect a model</h2>
        <p className="quiet">
          Sign in to a model provider or add an API key to start your first agent.
        </p>
      </div>
      <div className="settings-card">
        {STARTER_PROVIDERS.map(({ provider, name, detail }) => (
          <button
            key={provider}
            type="button"
            className="item-head"
            onClick={() => go(`${MODELS_PATH}?provider=${encodeURIComponent(provider)}`)}
          >
            <MakerLogo provider={provider} />
            <span className="what">
              <span>{name}</span>
              <span className="quiet">{detail}</span>
            </span>
            <ChevronIcon />
          </button>
        ))}
        <button type="button" className="item-head" onClick={() => go(MODELS_PATH)}>
          <ModelsIcon />
          <span className="what">
            <span>More providers</span>
            <span className="quiet">OpenRouter, OpenAI API, custom gateways</span>
          </span>
          <ChevronIcon />
        </button>
      </div>
      <div className="connect-model-actions">
        <Button onClick={() => go(MODELS_PATH)}>Open Models</Button>
      </div>
    </section>
  );
}
