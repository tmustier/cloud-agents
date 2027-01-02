export type Screen = {
  name: string;
  path: string;
  /** Where it is opened from; the archive, unless given, which nothing on it needs. */
  from?: string;
  /** Run in the page once there, to open what lies over it. */
  open?: string;
  /** What `open` opens takes room in the page, and moves what is below it. */
  isInPage?: true;
  /** What must actually be in view once it has settled. */
  shows?: string;
  /** Written in it once it was seen empty, as it then goes away when it is left. */
  draft?: string;
  /** The device doesn't keep it, so a page opened again reads it from the server and may say that it loads. */
  isReadAgain?: true;
};

/** Presses, one after the other, what says one of these words. */
export const press = (...labels: ReadonlyArray<string>): string => `(async () => {
  for (const label of ${JSON.stringify(labels)}) {
    const find = () => [...document.querySelectorAll("button, summary, [role=menuitem], a, label.choice, .chosen-from label")].findLast(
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
  { name: "New thread", path: "/new" },
  { name: "Models", path: "/settings/models" },
  { name: "Cost", path: "/cost" },
  { name: "Settings", path: "/settings" },
  { name: "Settings, secrets", path: "/settings/secrets" },
  { name: "Settings, platform keys", path: "/settings/platform" },
  { name: "Chat with a question", path: "/a/asks" },
  { name: "Chat with pictures", path: CRITIQUE },
  { name: "Chat with a map", path: "/a/sydney-itinerary", shows: ".map-view .slippy" },
  { name: "Chat with a file", path: "/a/works", shows: ".reveal.tail-wrap" },
  { name: "Chat with an email", path: "/a/approval" },
  { name: "Chat with an email that others wait for", path: "/a/letters", shows: ".approval-why" },
  { name: "Chat that asks for a secret", path: "/a/secret" },
  { name: "Chat with choices", path: "/a/choice", shows: ".next-wrap .step:enabled" },
  {
    name: "Chat with a page in a question",
    path: "/a/forecast",
    shows: ".views .view[aria-current=true]",
  },
  {
    name: "Chat with a page inline",
    path: "/a/pushed",
    shows: ".made > .live-page[data-drawn=true]",
  },
  { name: "Chat with three files and a desktop", path: "/a/parish", shows: "#view-shown-desktop" },
  { name: "Chat with a message link", path: "/a/devloop#m2-0", shows: "#m2-0[data-linked]" },
  {
    name: "Chat with a message link from another day",
    path: "/a/trains#m4-0",
    shows: "#m4-0[data-linked]",
  },
  {
    name: "Chat with its steps shown",
    path: "/a/pull",
    open: press("Worked for"),
    isInPage: true,
    shows: ".step-fold",
  },
  { name: "Chat with a long history", path: "/a/long", shows: "#m600-0" },
  {
    name: "Chat with an older message link",
    path: "/a/long#m301",
    shows: "#m301[data-linked]",
    isReadAgain: true,
  },
  { name: "Another member's chat", path: "/a/theirs-read" },
  { name: "Files of an agent", path: "/a/works/changes" },
  { name: "Agents an agent started", path: "/a/works/agents" },
  {
    name: "Project dialog",
    path: "/a/merged",
    open: press("More", "Move to another project"),
    shows: 'dialog[open][aria-label="Move to a project"]',
  },
  {
    name: "Chrome profile dialog",
    path: "/a/merged",
    open: press("More", "Chrome profile"),
    shows: 'dialog[open][aria-label="Chrome profile"]',
  },
  {
    name: "Tokens and cost",
    path: "/a/merged",
    open: press("More", "Tokens and cost"),
    shows: "[role=dialog].usage",
  },
];
