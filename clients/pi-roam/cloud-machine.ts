import type { FolderPath } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import { FileError } from "@earendil-works/pi-roam/v1/server";
import type { MachineConnector } from "@earendil-works/pi-roam/v1/server/environments";
import { CloudMachine } from "./contract.ts";

/** Pi puts a new session's folder at `scratch/<session id>` beside a machine's uploads folder. */
const HOME = "/cloud";
const UPLOADS = `${HOME}/uploads`;

const NOT_HERE =
	"Pi can't open a cloud session's files, changes or terminal here yet. They are in Agents, under the session's name.";

/**
 * The machine new cloud sessions start on. Each session has its own sandbox, which its agent uses directly, so this
 * environment only answers what Pi asks when it makes a session: that its folder is there.
 */
export const cloudConnector: MachineConnector = {
	kind: CloudMachine.name,
	connect: async () => ({
		host: {
			env: foldersOnly(),
			// Pi Roam brands full paths and exports no parser for them.
			home: HOME as FolderPath,
			hidden: [],
			platform: "posix",
			uploads: UPLOADS,
			fetch: async () => {
				throw new Error(NOT_HERE);
			},
		},
		close: () => {},
	}),
};

export function foldersOnly(): ExecutionEnv {
	const refused = async (path?: unknown) => ({
		ok: false as const,
		error: new FileError("not_supported", NOT_HERE, typeof path === "string" ? path : undefined),
	});
	const done = async () => ({ ok: true as const, value: undefined });
	const same = async (path: string) => ({ ok: true as const, value: path });
	const isHere = (path: string) => path === "/" || path === HOME || path.startsWith(`${HOME}/`);
	return {
		id: "cloud",
		cwd: HOME,
		absolutePath: same,
		canonicalPath: async (path) => (isHere(path) ? same(path) : missing(path)),
		joinPath: async (parts) => ({ ok: true, value: parts.join("/").replace(/\/+/g, "/") }),
		exists: async (path) => ({ ok: true, value: isHere(path) }),
		fileInfo: async (path) =>
			isHere(path)
				? {
						ok: true,
						value: { name: path.slice(path.lastIndexOf("/") + 1), path, kind: "directory", size: 0, mtimeMs: 0 },
					}
				: missing(path),
		listDir: async (path) => (isHere(path) ? { ok: true, value: [] } : missing(path)),
		createDir: async (path) => (isHere(path) ? done() : refused(path)),
		readTextFile: refused,
		openTextLineReader: refused,
		readTextLines: refused,
		readBinaryFile: refused,
		openBinaryReader: refused,
		writeFile: refused,
		appendFile: refused,
		truncateFile: refused,
		flushFile: refused,
		flushDir: refused,
		renameFile: refused,
		openDirReader: refused,
		watch: refused,
		remove: refused,
		createTempDir: refused,
		createTempFile: refused,
		exec: async () => {
			throw new Error(NOT_HERE);
		},
		cleanup: async () => {},
	};
}

function missing(path: string) {
	return { ok: false as const, error: new FileError("not_found", `${path} isn't there`, path) };
}
