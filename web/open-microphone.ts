import { note } from "./note.ts";

/**
 * The microphone, or why there is none in words for a person: a browser's own say neither what was refused nor what
 * helps. Call it before any `await` in the handler of a press: once it was refused, WebKit asks the person again only
 * within one, and until the page is loaded anew refuses all else without a word:
 * https://github.com/WebKit/WebKit/blob/main/Source/WebKit/UIProcess/UserMediaPermissionRequestManagerProxy.cpp
 */
export async function openMicrophone(audio: MediaTrackConstraints): Promise<MediaStream> {
  const askedAt = performance.now();
  try {
    return await navigator.mediaDevices.getUserMedia({ audio });
  } catch (error) {
    const name = error instanceof Error ? error.name : undefined;
    // Nobody answers a question within some tenths of a second, so the time tells whether there was one.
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
