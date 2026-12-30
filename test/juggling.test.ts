import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { RESTING, ROUND, SHOWN, actOf } from "../web/juggling.ts";

const styles = readFileSync(join(import.meta.dirname, "..", "web", "page.css"), "utf8");

function translateOf(selector: string): string {
  const [, value] =
    new RegExp(
      String.raw`\n${selector.replaceAll(/[.()>:+]/g, String.raw`\$&`)} \{\n  translate: ([^;]+);`,
    ).exec(styles) ?? [];
  if (value === undefined) {
    throw new Error(`page.css has no translate for ${selector}`);
  }
  return value;
}

const numbers = (translate: unknown) => String(translate).split(" ").map(Number.parseFloat);
const close = (one: unknown, other: unknown) => {
  const [x = 0, y = 0] = numbers(one);
  const [toX = 0, toY = 0] = numbers(other);
  expect(Math.hypot(x - toX, y - toY)).toBeLessThan(0.11);
};

it("begins and ends an act where a cloud holds its balls while it rests, so that nothing jumps", () => {
  for (const rounds of [1, 2, 3]) {
    const act = actOf(rounds);
    // The balls are alike, so each may end where another began.
    const ends = [1, 2, 0];
    for (const [which, ball] of act.balls.entries()) {
      close(ball[0]?.translate, translateOf(`.balls > :nth-child(${which + 1})`));
      close(ball.at(-1)?.translate, translateOf(`.balls > :nth-child(${(ends[which] ?? 0) + 1})`));
      close(`${RESTING[which]?.[0]}% ${RESTING[which]?.[1]}%`, ball[0]?.translate);
    }
    for (const [which, paw] of act.paws.entries()) {
      const rests = translateOf(`.busy > .paws > :${which === 0 ? "first" : "last"}-child`);
      close(paw[0]?.translate, rests);
      close(paw.at(-1)?.translate, rests);
    }
    expect(translateOf(".busy > .paws > :last-child")).toBe(`${SHOWN[0]}% ${SHOWN[1]}%`);
    expect(act.body[0]?.scale).toBe("1 1");
    expect(act.body.at(-1)?.scale).toBe("1 1");
    expect(act.eyes.at(-1)?.transform).toBe("translate(0%, 0%)");
  }
});

it("moves every part forward in time, from the start of an act to its end", () => {
  const act = actOf(2);
  for (const part of [...act.balls, ...act.paws, act.eyes, act.body]) {
    const offsets = part.map(({ offset }) => Number(offset));
    expect(offsets[0]).toBe(0);
    expect(offsets.at(-1)).toBe(1);
    expect(offsets).toEqual(offsets.toSorted((one, other) => one - other));
  }
});

it("juggles as many rounds as asked, each ball a third of a round behind the last", () => {
  const twelfth = (rounds: number, at: number) => at / actOf(rounds).long;
  expect(actOf(1).long + 12).toBe(actOf(2).long);
  const act = actOf(2);
  const at = (ball: number, time: number) =>
    act.balls[ball]?.find(({ offset }) => Math.abs(Number(offset) - twelfth(2, time)) < 1e-9)
      ?.translate;
  const place = (step: number) => `${ROUND[step % 12]?.[0]}% ${ROUND[step % 12]?.[1]}%`;
  for (let time = 6; time <= 30; time++) {
    expect(at(0, time)).toBe(place(time - 2));
    expect(at(1, time)).toBe(place(time - 6 + 8));
    expect(at(2, time)).toBe(place(time - 6));
  }
});

it("sends the last ball higher than any round, and catches it on its head", () => {
  const top = Math.min(...ROUND.map(([, y]) => y));
  const [, second] = actOf(2).balls;
  const heights = (second ?? []).map(({ translate }) => numbers(translate)[1] ?? 0);
  expect(Math.min(...heights)).toBeLessThan(top - 80);
  close(second?.at(-1)?.translate, "0% -61.5%");
});
