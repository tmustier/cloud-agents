export type Skill = { name: string; description: string };

/** Where container/Dockerfile puts the skills. */
const FOLDER = "/opt/skills";

export function skillsText(skills: ReadonlyArray<Skill>): string {
  const list = skills.map(({ name, description }) => `- ${name}: ${description}`).join("\n");
  return `Skills are instructions for particular kinds of work. When a task matches one, read ${FOLDER}/<name>/SKILL.md before you start; paths in it are relative to its folder. What these skills call preinstalled is.\n\n${list}`;
}
