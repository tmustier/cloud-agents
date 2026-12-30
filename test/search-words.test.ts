import { describe, expect, it } from "vite-plus/test";
import { hasWords, lettersApart, plain } from "../src/search-words.ts";

describe("the words of a search", () => {
  it("start words of a name, in any order and form", () => {
    const name = plain("Fix scrollbar and Swipe UI bugs · Kraków");
    expect(hasWords(name, "swipe")).toBe(true);
    expect(hasWords(name, "swiping fix")).toBe(true);
    expect(hasWords(name, "krakow scroll")).toBe(true);
    expect(hasWords(name, "bar")).toBe(false);
    expect(hasWords(name, "swipe sydney")).toBe(false);
    expect(hasWords(name, "—")).toBe(false);
  });

  it("are as far apart as the letters that somebody got wrong", () => {
    expect(lettersApart("serach", "search", 1)).toBe(1);
    expect(lettersApart("swipeing", "swiping", 1)).toBe(1);
    expect(lettersApart("olease", "please", 1)).toBe(1);
    expect(lettersApart("search", "search", 1)).toBe(0);
    expect(lettersApart("search", "starve", 1)).toBe(2);
  });
});
