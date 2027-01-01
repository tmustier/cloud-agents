import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { allControls, controlsIn, NAME_ATTRIBUTE } from "../scripts/control-names.ts";
import { fc } from "./property.ts";

const names = (code: string) => controlsIn("web/some-view.tsx", code).map(({ name }) => name);

describe("what the page's controls are called", () => {
  it("names a control by its file, its component and the words its source gives it", () => {
    expect(
      names(`
        import { Button } from "@earendil-works/elanor-react";
        function Card({ name, isOn, archive, Row }) {
          return (
            <div onClick={() => archive(name)}>
              <button aria-label={\`Open \${name}\`} />
              <button>{isOn ? "Pause" : "Resume"}</button>
              <button className="icon">{name}</button>
              <button onClick={() => void archive(name)}>{name}</button>
              <Button onClick={archive}>Archive</Button>
              <Row onClick={archive} />
              <a href={name}>{name}</a>
            </div>
          );
        }`),
    ).toEqual([
      "some-view/Card Pause|Resume Archive",
      "some-view/Card Open …",
      "some-view/Card Pause|Resume",
      "some-view/Card .icon",
      "some-view/Card archive()",
      "some-view/Card Archive",
      "some-view/Card a",
    ]);
  });

  it("never takes a word from what only the running page knows", () => {
    void fc.assert(
      fc.property(fc.stringMatching(/^[a-z]{3,12}$/), (word) => {
        const value = `marzipan_${word}`;
        for (const code of [
          `const A = () => <button title={${value}}>{${value}.name}</button>;`,
          `const A = () => <button aria-label={\`\${${value}}\`} className={${value}} />;`,
          `const A = () => <input value={${value}} placeholder={${value} ?? ${value}} />;`,
        ]) {
          expect(names(code).join()).not.toContain("marzipan");
        }
      }),
    );
  });

  it("finds the page's own, and no source gives itself a name that could hold something else", () => {
    const all = allControls();
    expect([...all.keys()]).toEqual(
      expect.arrayContaining(["focus-view/Card Archive", "agent-list/Item a"]),
    );
    const web = join(import.meta.dirname, "../web");
    const byHand = readdirSync(web, { recursive: true, encoding: "utf8" }).filter(
      (file) =>
        file.endsWith(".tsx") && readFileSync(join(web, file), "utf8").includes(NAME_ATTRIBUTE),
    );
    expect(byHand).toEqual([]);
  });
});
