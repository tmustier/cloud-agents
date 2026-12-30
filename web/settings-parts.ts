/** The parts of the settings by the end of their address, `/settings/<part>`, with what each is called. */
export const SETTINGS_PARTS = {
  connections: "Connections",
  secrets: "Secrets",
  details: "Your details",
  projects: "Projects",
  sandbox: "Sandbox",
  profiles: "Chrome profiles",
  members: "Members",
  appearance: "Appearance",
  notifications: "Notifications",
  voice: "Voice",
  platform: "Platform keys",
} as const;

export type SettingsPart = keyof typeof SETTINGS_PARTS;

const isPart = (part: string): part is SettingsPart => Object.hasOwn(SETTINGS_PARTS, part);

export const settingsPart = (part: string | undefined): SettingsPart | undefined =>
  part !== undefined && isPart(part) ? part : undefined;
