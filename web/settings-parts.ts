export const SETTINGS_PARTS = {
  connections: "Connections",
  secrets: "Secrets",
  details: "Your details",
  decides: "How you decide",
  projects: "Projects",
  sandbox: "Sandbox",
  profiles: "Chrome profiles",
  members: "Members",
  links: "Shared links",
  appearance: "Appearance",
  notifications: "Notifications",
  voice: "Voice",
  platform: "Platform keys",
} as const;

export type SettingsPart = keyof typeof SETTINGS_PARTS;

const isPart = (part: string): part is SettingsPart => Object.hasOwn(SETTINGS_PARTS, part);

export const settingsPart = (part: string | undefined): SettingsPart | undefined =>
  part !== undefined && isPart(part) ? part : undefined;
