import type { EntryRecord, ToolRegistration } from "@earendil-works/pi-durable";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { imageData, imagesOf, storedImageId } from "./images";
import type { SqlImageStore } from "./images";
import { isJsonObject } from "./parse";

const says = (text: string, isError = false) => ({
  output: [{ type: "text" as const, text }],
  isError,
});

export function transcriptImages(host: {
  entries: (min: number) => AsyncIterable<EntryRecord>;
  store: () => SqlImageStore;
  beforeRemoval: () => Promise<void>;
  ready: () => Promise<void>;
}): ToolRegistration {
  return {
    name: "transcript_images",
    deferred: true,
    description:
      "List pictures returned by tools in this conversation, copy them to a temporary folder for local checks, or permanently remove a picture that showed a secret. Removal replaces identical pictures here with a dated note. It cannot recall earlier model requests, sent files or separate copies on disk.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        after: {
          type: "integer",
          minimum: 0,
          description: "List pictures after this entry id (not an agent_transcript line number).",
        },
        through: { type: "integer", minimum: 1, description: "Last entry to include." },
        save: {
          type: "boolean",
          description:
            "Also copy the listed pictures to a new folder under /tmp on your machine. The answer gives its path.",
        },
        remove: {
          type: "integer",
          minimum: 1,
          description: "Instead of listing: the entry id from the list whose picture to remove.",
        },
        reason: {
          type: "string",
          description:
            "For removal, what was exposed, without the value. Appears in the conversation.",
        },
      },
    },
    replay: "unsafe",
    execute: async (args, api, context) => {
      if (!isJsonObject(args)) {
        return says("Give an object.", true);
      }
      const { after = 0, through = Number.MAX_SAFE_INTEGER, remove, reason, save } = args;
      const store = host.store();
      if (remove !== undefined || reason !== undefined) {
        if (
          typeof remove !== "number" ||
          !Number.isSafeInteger(remove) ||
          remove < 1 ||
          typeof reason !== "string" ||
          !reason.trim() ||
          save !== undefined ||
          args.after !== undefined ||
          args.through !== undefined
        ) {
          return says(
            "Give remove (one entry id) and reason together, with no other options.",
            true,
          );
        }
        for await (const entry of host.entries(remove)) {
          if (
            entry.id !== remove ||
            !entry.model?.every((message) => message.role === "toolResult")
          ) {
            break;
          }
          const images = imagesOf(entry);
          const image = images[0];
          const id = image && storedImageId(image);
          if (!id || images.length !== 1) {
            break;
          }
          const note = `[Picture removed by this agent at ${new Date().toISOString()}: ${reason.trim()}]`;
          await host.beforeRemoval();
          await store.remove(id, note);
          return says(store.removal(id) ?? note);
        }
        return says(
          `Entry ${remove} does not have a single stored tool picture. List pictures with transcript_images.`,
          true,
        );
      }
      if (
        typeof after !== "number" ||
        !Number.isSafeInteger(after) ||
        after < 0 ||
        typeof through !== "number" ||
        !Number.isSafeInteger(through) ||
        through <= after ||
        (save !== undefined && typeof save !== "boolean")
      ) {
        return says("Give entry numbers, through greater than after.", true);
      }
      const lines: Array<string> = [];
      const dir = `/tmp/transcript-images-${crypto.randomUUID()}`;
      if (save) {
        if (!api.env) {
          return says("There is no machine to save to.", true);
        }
        await host.ready();
        getOrThrow(await api.env.createDir(dir, { recursive: false }, context));
      }
      for await (const entry of host.entries(after + 1)) {
        if (entry.id > through) {
          break;
        }
        if (!entry.model?.every((message) => message.role === "toolResult")) {
          continue;
        }
        for (const [index, image] of imagesOf(entry).entries()) {
          const name = `${entry.id}-${index}.${image.mimeType.split("/")[1]?.replaceAll(/[^a-z0-9]/gi, "") || "img"}`;
          if (save && api.env) {
            const data = await imageData(image, store);
            if (!data) {
              throw new Error(`Missing picture ${name}`);
            }
            getOrThrow(
              await api.env.writeFile(
                `${dir}/${name}`,
                new Uint8Array(Buffer.from(data, "base64")),
                context,
              ),
            );
          }
          lines.push(`${entry.id}: ${name}`);
        }
      }
      return says(
        [`${lines.length} tool pictures${save ? ` copied to ${dir}` : ""}.`, ...lines].join("\n"),
      );
    },
  };
}
