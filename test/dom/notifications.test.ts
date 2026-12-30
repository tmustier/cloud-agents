// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { Notifications } from "../../web/notifications.tsx";

vi.mock("../../web/home-screen.tsx", () => ({
  AddToHomeScreen: () => null,
  isIPhoneOrIPad: false,
  isOnHomeScreen: false,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

function firstDrawn(permission: NotificationPermission | undefined) {
  if (permission !== undefined) {
    vi.stubGlobal("Notification", { permission });
    vi.stubGlobal("PushManager", {});
    vi.stubGlobal("navigator", { userAgent: "", serviceWorker: {} });
  }
  const box = document.createElement("div");
  box.innerHTML = renderToStaticMarkup(createElement(Notifications));
  const device = Array.from(box.querySelectorAll(".item-head")).at(-1);
  return { says: device?.lastElementChild?.textContent, waits: device?.querySelector(":disabled") };
}

it("says from the start what the browser knows of notifications without a wait", () => {
  expect(firstDrawn(undefined)).toEqual({ says: "Off", waits: null });
  expect(firstDrawn("denied")).toEqual({ says: "Off", waits: null });
  expect(firstDrawn("default")).toEqual({ says: "Turn on", waits: null });
});

it("shows the button it most likely needs until the subscription is read", () => {
  expect(firstDrawn("granted")).toMatchObject({ says: "Turn off", waits: expect.anything() });
  localStorage.setItem("notifications-declined", "1");
  expect(firstDrawn("granted")).toMatchObject({ says: "Turn on", waits: expect.anything() });
});
