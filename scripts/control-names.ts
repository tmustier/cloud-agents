import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { RolldownMagicString } from "rolldown";
import { parseSync, Visitor } from "rolldown/utils";
import type { ESTree } from "rolldown/utils";
import type { Plugin } from "vite-plus";

/** The attribute the page's recorder reads a control's name from. */
export const NAME_ATTRIBUTE = "data-control";

const PRESSED = new Set(["a", "button", "summary", "input", "textarea", "select", "label"]);
const LIBRARY = /^@earendil-works\/elanor-/;
const LABELS = ["aria-label", "label", "title", "placeholder", "name"] as const;
// agent-default (not a user rule): 2027-01-01 — a longer label says no more about which control it is.
const MAX_LABEL_CHARS = 60;

type Attribute = ESTree.JSXAttribute;
type Control = { readonly name: string; readonly at: number; readonly line: number };

const tidy = (words: string) => words.replaceAll(/\s+/g, " ").trim();

/** The words the source itself spells out in `node`, with … for what only the running page knows. */
function literal(node: ESTree.Node | null | undefined): string {
  switch (node?.type) {
    case "Literal":
      return typeof node.value === "string" ? node.value : "";
    case "JSXText":
      return node.value;
    case "JSXExpressionContainer":
      return literal(node.expression);
    case "TemplateLiteral":
      return node.quasis.map(({ value }) => value.cooked ?? "").join("…");
    case "ConditionalExpression": {
      const words = [literal(node.consequent), literal(node.alternate)].filter((one) =>
        /\w/.test(one),
      );
      return [...new Set(words)].join("|");
    }
    case "LogicalExpression":
      return literal(node.right);
    case "JSXElement":
    case "JSXFragment":
      return node.children.map(literal).join(" ");
    default:
      return "";
  }
}

/** What a press calls, for a control whose words only the running page knows. */
function calledIn(node: ESTree.Node | null | undefined): string {
  switch (node?.type) {
    case "JSXExpressionContainer":
      return calledIn(node.expression);
    case "Identifier":
      return node.name === "undefined" ? "" : `${node.name}()`;
    case "ArrowFunctionExpression":
      return calledIn(node.body);
    case "UnaryExpression":
      return calledIn(node.argument);
    case "CallExpression":
      return calledIn(node.callee);
    case "MemberExpression":
      return node.property.type === "Identifier" ? `${node.property.name}()` : "";
    case "LogicalExpression":
      return calledIn(node.right);
    case "ConditionalExpression":
      return calledIn(node.consequent) || calledIn(node.alternate);
    case "BlockStatement": {
      const calls = node.body.flatMap((one) =>
        one.type === "ExpressionStatement" ? [calledIn(one.expression)] : [],
      );
      return calls.findLast((one) => one !== "") ?? "";
    }
    default:
      return "";
  }
}

const component = (name: string | undefined) =>
  name !== undefined && /^[A-Z]/.test(name) ? name : undefined;

const isAttribute = (node: ESTree.Node): node is Attribute => node.type === "JSXAttribute";

function labelOf(element: ESTree.JSXElement): string {
  const attributes = new Map(
    element.openingElement.attributes
      .filter(isAttribute)
      .map(({ name, value }) => [name.type === "JSXIdentifier" ? name.name : "", value]),
  );
  const candidates = [
    ...LABELS.slice(0, 2).map((name) => literal(attributes.get(name))),
    literal({ ...element, type: "JSXElement" }),
    ...LABELS.slice(2).map((name) => literal(attributes.get(name))),
    calledIn(attributes.get("onClick")),
    literal(attributes.get("className")).replaceAll(/(?:^|\s)/g, "."),
  ].map(tidy);
  const found = candidates.find((words) => /\w/.test(words)) ?? "";
  return found.length > MAX_LABEL_CHARS ? `${found.slice(0, MAX_LABEL_CHARS)}…` : found;
}

/**
 * What can be pressed in a file of the page, each named by its file, its component and the words the source gives it,
 * such as `focus-view/ReplyBox Send`. Only words of the source get into a name, so it can't say what an owner wrote.
 */
export function controlsIn(file: string, code: string): Array<Control> {
  const { program, errors } = parseSync(file, code, { lang: "tsx" });
  if (errors.length > 0) {
    return [];
  }
  const screen = basename(file).replace(/\.tsx$/, "");
  const library = new Set<string>();
  const components: Array<string> = [];
  const controls: Array<Control> = [];
  const enter = (name: string | undefined) => components.push(name ?? components.at(-1) ?? "");
  const leave = () => components.pop();
  new Visitor({
    ImportDeclaration({ source, specifiers }) {
      if (LIBRARY.test(source.value)) {
        for (const { local } of specifiers) {
          library.add(local.name);
        }
      }
    },
    FunctionDeclaration: ({ id }) => void enter(component(id?.name)),
    "FunctionDeclaration:exit": leave,
    VariableDeclarator: ({ id }) =>
      void enter(component(id.type === "Identifier" ? id.name : undefined)),
    "VariableDeclarator:exit": leave,
    JSXElement(element) {
      const { openingElement } = element;
      const tag = code.slice(openingElement.name.start, openingElement.name.end);
      const names = openingElement.attributes
        .filter(isAttribute)
        .map(({ name }) => (name.type === "JSXIdentifier" ? name.name : ""));
      const isPressed =
        PRESSED.has(tag) ||
        (names.some((name) => name === "onClick" || name === "href") &&
          (/^[a-z]/.test(tag) || library.has(tag.split(".")[0] ?? "")));
      if (isPressed && !names.includes(NAME_ATTRIBUTE)) {
        const label = labelOf(element) || tag;
        controls.push({
          name: tidy(`${screen}/${components.at(-1) ?? ""} ${label}`),
          at: openingElement.name.end,
          line: code.slice(0, element.start).split("\n").length,
        });
      }
    },
  }).visit(program);
  return controls;
}

/** Names every control of the page as it is built, so that no one has to. */
export const controlNames: Plugin = {
  name: "control-names",
  enforce: "pre",
  transform: {
    filter: { id: /\/web\/[^?]*\.tsx$/ },
    handler(code, id) {
      const controls = controlsIn(id, code);
      if (controls.length === 0) {
        return undefined;
      }
      const named = new RolldownMagicString(code);
      for (const { name, at } of controls) {
        named.appendLeft(at, ` ${NAME_ATTRIBUTE}={${JSON.stringify(name)}}`);
      }
      return { code: named.toString(), map: named.generateMap({ hires: true }).toString() };
    },
  },
};

const WEB = join(import.meta.dirname, "../web");

/** Each name with the places in the source that carry it. */
export function allControls(): Map<string, Array<string>> {
  const found = new Map<string, Array<string>>();
  for (const file of readdirSync(WEB, { recursive: true, encoding: "utf8" })) {
    if (file.endsWith(".tsx")) {
      for (const { name, line } of controlsIn(file, readFileSync(join(WEB, file), "utf8"))) {
        found.set(name, [...(found.get(name) ?? []), `web/${file}:${line}`]);
      }
    }
  }
  return found;
}

if (import.meta.main) {
  const lines = [...allControls()]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([name, places]) => `${name}\t${places.join(" ")}\n`);
  process.stdout.write(lines.join(""));
}
