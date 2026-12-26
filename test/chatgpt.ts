import type { Credential, CredentialStore } from "@earendil-works/pi-ai";

const CLAIMS = btoa(
  JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "account-1" } }),
);

/** A store that holds a ChatGPT sign-in, whose token names an account as OpenAI's do. */
export function chatGptSignIn(): CredentialStore {
  const signIn: Credential = {
    type: "oauth",
    access: `e30.${CLAIMS}.signature`,
    refresh: "refresh",
    expires: Date.now() + 3_600_000,
  };
  return {
    read: async () => signIn,
    list: async () => [{ providerId: "openai-codex", type: "oauth" }],
    modify: async (_provider, change) => (await change(signIn)) ?? signIn,
    delete: async () => {},
  };
}
