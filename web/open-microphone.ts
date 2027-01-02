import { note } from "./note.ts";

// Browsers' own errors say neither what was refused nor what helps, so this says it in words for a person. Call it
// before any `await` in a press handler: once access was refused, WebKit asks again only within a press, and until
// the page is reloaded refuses every other request silently:
// https://github.com/WebKit/WebKit/blob/main/Source/WebKit/UIProcess/UserMediaPermissionRequestManagerProxy.cpp
export async function openMicrophone(audio: MediaTrackConstraints): Promise<MediaStream> {
  const askedAt = performance.now();
  try {
    return await navigator.mediaDevices.getUserMedia({ audio });
  } catch (error) {
    const name = error instanceof Error ? error.name : undefined;
    // Nobody answers a permission prompt within a few tenths of a second, so a quick refusal means there was no
    // prompt.
    note("no microphone", {
      why: name ?? "…",
      ms: Math.round(performance.now() - askedAt),
      isVisible: document.visibilityState === "visible",
    });
    if (name === "NotAllowedError") {
      throw new Error(
        "Your browser didn’t let this page use the microphone. Press the microphone to be asked again, or allow it for this site in your browser’s settings.",
        { cause: error },
      );
    }
    if (name === "NotFoundError") {
      throw new Error("No microphone was found.", { cause: error });
    }
    throw error;
  }
}
