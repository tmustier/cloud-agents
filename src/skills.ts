export type Skill = { name: string; description: string };

/** Where container/Dockerfile puts the skills. */
const FOLDER = "/opt/skills";

export function skillsText(skills: ReadonlyArray<Skill>, portable = false): string {
  const list = skills.map(({ name, description }) => `- ${name}: ${description}`).join("\n");
  return `Skills are instructions for particular kinds of work. When a task matches one, read ${FOLDER}/<name>/SKILL.md before you start; paths in it are relative to its folder. ${portable ? "The preinstalled programs listed in these skills refer to Cloudflare. Here Python is python3 and some document libraries and programs need installing." : "What these skills call preinstalled is."}\n\n${list}`;
}
