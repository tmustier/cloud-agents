export type Screen = {
  name: string;
  path: string;
  /** Where it is opened from; the archive, unless given, which nothing on it needs. */
  from?: string;
  /** Run in the page once there, to open what lies over it. */
  open?: string;
};

/** Presses, one after the other, what says one of these words. */
const press = (...labels: ReadonlyArray<string>): string => `(async () => {
  for (const label of ${JSON.stringify(labels)}) {
    const find = () => [...document.querySelectorAll("button, summary, [role=menuitem], a")].findLast(
      (one) => (one.ariaLabel ?? one.textContent.trim()).startsWith(label) && one.checkVisibility() && one.closest("[inert]") === null);
    for (let tries = 0; find() === undefined && tries < 60; tries += 1) {
      await new Promise((done) => setTimeout(done, 50));
    }
    if (find() === undefined) throw new Error("Nothing says " + label);
    find().click();
    await new Promise((done) => setTimeout(done, 350));
  }
})()`;

const CRITIQUE = "/a/3f2a9c1e-5b7d-4e8a-9c0f-1a2b3c4d5e6f";

export const SCREENS: ReadonlyArray<Screen> = [
  { name: "Threads", path: "/" },
  { name: "Focus", path: "/focus" },
  { name: "Scheduled", path: "/scheduled" },
  { name: "Archive", path: "/archive", from: "/scheduled" },
  { name: "New agent", path: "/new" },
  { name: "Models", path: "/settings/models" },
  { name: "Cost", path: "/cost" },
  { name: "Settings", path: "/settings" },
  { name: "Settings, secrets", path: "/settings/secrets" },
  { name: "Settings, platform keys", path: "/settings/platform" },
  { name: "Chat with a question", path: "/a/asks" },
  { name: "Chat with pictures", path: CRITIQUE },
  { name: "Chat with a map", path: "/a/sydney-itinerary" },
  { name: "Chat with a file", path: "/a/works" },
  { name: "Chat with an email", path: "/a/approval" },
  { name: "Chat that asks for a secret", path: "/a/secret" },
  { name: "Chat with choices", path: "/a/choice" },
  { name: "Chat with a page", path: "/a/forecast" },
  { name: "Another member's chat", path: "/a/theirs-read" },
  { name: "Files of an agent", path: "/a/works/changes" },
  { name: "Agents an agent started", path: "/a/works/agents" },
  { name: "Project dialog", path: "/a/merged", open: press("More", "Move to another project") },
  { name: "Chrome profile dialog", path: "/a/merged", open: press("More", "Chrome profile") },
  { name: "Tokens and cost", path: "/a/merged", open: press("More", "Tokens and cost") },
];
