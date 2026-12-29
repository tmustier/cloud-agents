import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseSync } from "rolldown/utils";

export function rpcMethods(source: string): Array<string> {
  const { program, errors } = parseSync("worker.ts", source);
  if (errors.length) {
    throw new Error(errors.map((error) => error.message).join("\n"));
  }
  const methods: Array<string> = [];
  for (const statement of program.body) {
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (
      declaration?.type !== "ClassDeclaration" ||
      !declaration.id ||
      declaration.superClass?.type !== "Identifier" ||
      declaration.superClass.name !== "DurableObject"
    ) {
      continue;
    }
    for (const member of declaration.body.body) {
      if (
        member.type === "MethodDefinition" &&
        member.kind === "method" &&
        !member.static &&
        !member.computed &&
        member.key.type === "Identifier" &&
        member.accessibility !== "private" &&
        member.accessibility !== "protected"
      ) {
        methods.push(`${declaration.id.name}.${member.key.name}`);
      }
    }
  }
  return methods;
}

function git(...args: Array<string>): string {
  return execFileSync("git", args, { encoding: "utf8" }).trimEnd();
}

function methodsAt(ref?: string): Set<string> {
  const files = git("grep", "-l", "-w", "DurableObject", ...(ref ? [ref] : []), "--", "src/*.ts");
  const methods = new Set(
    files
      .split("\n")
      .flatMap((file) => rpcMethods(ref ? git("show", file) : readFileSync(file, "utf8"))),
  );
  if (!methods.size) {
    throw new Error(`Found no Durable Object methods in ${ref ?? "the working tree"}`);
  }
  return methods;
}

if (import.meta.main) {
  const base = process.argv[2] ?? "origin/release";
  const before = methodsAt(base);
  const after = methodsAt(process.argv[3]);
  const added = [...after].filter((method) => !before.has(method)).sort();
  const removed = [...before].filter((method) => !after.has(method)).sort();
  if (added.length) {
    process.stderr.write(
      `New since ${base}: ${added.join(", ")}. Busy receivers may lack these methods for an hour. Check callers have a fallback or ship receivers first.\n`,
    );
  }
  if (removed.length) {
    process.stderr.write(
      `Missing since ${base}: ${removed.join(", ")}. Busy callers may still use these methods for an hour. Keep a forwarding method while versions overlap.\n`,
    );
    process.exitCode = 1;
  }
}
