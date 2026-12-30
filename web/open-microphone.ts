/** The microphone, or why there is none in words for a person: a browser's own say neither what was refused nor what helps. */
export async function openMicrophone(audio: MediaTrackConstraints): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({ audio });
  } catch (error) {
    const name = error instanceof Error ? error.name : undefined;
    if (name === "NotAllowedError") {
      throw new Error(
        "Your browser didn’t let this page use the microphone. Allow it for this site in your browser’s settings.",
        { cause: error },
      );
    }
    if (name === "NotFoundError") {
      throw new Error("No microphone was found.", { cause: error });
    }
    throw error;
  }
}
