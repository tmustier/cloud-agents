import { press, SCREENS } from "./screens.ts";
import type { Screen } from "./screens.ts";

/** `on` is the one width that has it, as the menu of a chat is another on a phone. */
export type Written = Screen & { on?: "phone" | "wide" };

const settings = (name: string, ...labels: ReadonlyArray<string>): Written => ({
  name: `Settings, ${name}`,
  path: "/settings",
  open: press(...labels),
});
const PROJECT = "dialog[open] [aria-label='The new project’s name']";

/** Forms, editors and searches that open on a screen: each has something to write in. */
export const OPENED: ReadonlyArray<Written> = [
  {
    name: "Move to a new project",
    path: "/a/merged",
    open: press("More", "weather-app", "New project"),
    shows: PROJECT,
    on: "phone",
  },
  {
    name: "Move to a new project",
    path: "/a/merged",
    open: press("More", "Move to another project", "New project"),
    shows: PROJECT,
    on: "wide",
  },
  {
    name: "New Chrome profile for an agent",
    path: "/a/merged",
    open: press("More", "Chrome profile", "New profile"),
    shows: "dialog[open] [aria-label='New profile name']",
    on: "wide",
  },
  {
    name: "Rename",
    path: "/a/merged",
    open: press("More", "Rename"),
    shows: "dialog[open] [name=name]",
  },
  { name: "Model picker", path: "/new", open: press("Model"), shows: ".picker input" },
  { name: "Project picker", path: "/new", open: press("Project"), shows: ".picker input" },
  {
    name: "New project from the picker",
    path: "/new",
    open: press("Project", "New project"),
    shows: "dialog[open] input",
  },
  { name: "Search", path: "/", open: press("Search"), shows: ".palette input" },
  {
    name: "Reply on a card",
    path: "/focus",
    open: press("Reply to"),
    shows: ".reply-box [contenteditable]",
    draft: "And the second one?",
  },
  {
    name: "Reply on a card that asks to fill in a form",
    path: "/focus",
    open: press("Next card", "Reply to Library loans"),
    shows: ".reply-box [contenteditable]",
    draft: "I signed in myself.",
  },
  {
    name: "Email to edit",
    path: "/a/approval",
    open: press("Show all or edit"),
    shows: ".approval[data-full] textarea",
    on: "phone",
  },
  {
    name: "Comment on a line",
    path: "/a/works/changes",
    open: press("Comment on line 3"),
    shows: ".comment textarea",
  },
  settings("MCP server", "Add MCP server"),
  settings("app", "Add app"),
  settings("new secret", "Add secret"),
  settings("secret", "NPM_TOKEN"),
  {
    ...settings("repositories of a secret", "NPM_TOKEN", "Repositories"),
    shows: ".picker input",
  },
  settings("phone", "Phone"),
  settings("email", "Email"),
  settings("address", "Add address"),
  settings("how you decide", "What agents read"),
  settings("new project", "New project"),
  settings("project", "weather-app"),
  settings("new profile", "New profile"),
  settings("member", "Add member"),
  settings("key", "Add key"),
  { name: "Custom provider", path: "/settings/models", open: press("Add custom provider") },
  { name: "Provider", path: "/settings/models", open: press("Add provider") },
  { name: "Alerts on cost", path: "/cost", open: press("Alerts") },
  { name: "Price of a plan", path: "/cost", open: press("ChatGPT plan") },
  { name: "Agents to search", path: "/a/century/agents", shows: ".started-row" },
  { name: "Chat with a form", path: "/a/fill", shows: ".questions" },
  { name: "Question with several answers", path: "/a/several", shows: ".options[data-several]" },
  { name: "Chat with choices in a form", path: "/a/waiver", shows: ".chosen-from" },
  {
    name: "Other answer in a form",
    path: "/a/waiver",
    open: press("Other"),
    shows: ".chosen-from > input",
  },
];

/** Every screen that stands by itself, and all that opens on one to be written in. */
export const WRITTEN: ReadonlyArray<Written> = [
  ...SCREENS.filter(({ open }) => open === undefined),
  ...OPENED,
];
