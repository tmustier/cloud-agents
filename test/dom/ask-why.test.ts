// @vitest-environment jsdom
import { act as reactAct, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

vi.hoisted(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

import { questionAbout } from "../../web/ask-in-new.ts";
import { storedDraft, storeDraft } from "../../web/draft.ts";
import { Notice } from "../../web/notice.tsx";
import { openMicrophone } from "../../web/open-microphone.ts";
import { reserveSession } from "../../web/owner.ts";
import { problemOf } from "../../web/problem.ts";
import type { Problem } from "../../web/problem.ts";

const act = (work: () => void | Promise<void>) =>
  reactAct(async () => {
    await work();
  });

afterEach(() => {
  document.body.innerHTML = "";
  history.replaceState(null, "", "/");
  storeDraft("new", []);
  Reflect.deleteProperty(navigator, "mediaDevices");
});

async function buttonsOf(problem: Problem, retry?: () => void) {
  const host = document.createElement("div");
  document.body.append(host);
  await act(() => {
    createRoot(host).render(createElement(Notice, { problem, ...(retry && { retry }) }));
  });
  return [...host.querySelectorAll("button")];
}

const wordsOf = (buttons: ReadonlyArray<HTMLButtonElement>) =>
  buttons.map(({ textContent }) => textContent);

const refusal = "The request is not allowed by the user agent.";

async function refused(): Promise<Problem> {
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: () =>
        Promise.reject(Object.assign(new Error(refusal), { name: "NotAllowedError" })),
    },
  });
  return openMicrophone({}).then(
    () => {
      throw new Error("The microphone opened.");
    },
    (error: unknown) => problemOf(error),
  );
}

it("offers to ask why where something went wrong, and nowhere else", async () => {
  const text = "Couldn’t save it.";
  expect(wordsOf(await buttonsOf({ text, signedOut: false }))).toEqual(["Ask why"]);
  expect(wordsOf(await buttonsOf({ text, signedOut: false }, () => {}))).toEqual([
    "Ask why",
    "Try again",
  ]);
  expect(await buttonsOf({ text, signedOut: false, isConnection: true })).toEqual([]);
  expect(await buttonsOf({ text, signedOut: false, isHint: true })).toEqual([]);
  expect(wordsOf(await buttonsOf({ text, signedOut: true }))).toEqual(["Sign in"]);
  history.replaceState(null, "", "/new");
  expect(await buttonsOf({ text, signedOut: false })).toEqual([]);
});

it("writes the question in New thread, after what is there, with what the browser said", async () => {
  reserveSession("ada");
  history.replaceState(null, "", "/a/works");
  storeDraft("new", ["Half a thought"]);
  const [ask] = await buttonsOf(await refused());
  await act(() => ask?.click());
  await vi.waitFor(() => expect(location.pathname).toBe("/new"));
  const written = storedDraft("new").join("");
  expect(written).toMatch(/^Half a thought\n\nWhat does this error mean/);
  expect(written).toContain("> Your browser didn’t let this page use the microphone.");
  expect(written).toContain("/a/works at ");
  expect(written).toContain(`Underneath: NotAllowedError: ${refusal}`);
});

it("says nothing twice where the browser’s words are all there is", () => {
  const question = questionAbout(problemOf(new Error("No such file.")), new Date(0));
  expect(question).not.toContain("Underneath");
  expect(question.match(/No such file\./g)).toHaveLength(1);
});
