import {
	type Context,
	contribute,
	type FacetHost,
	type FolderPath,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import { type VcsBackend, VcsBackends, vcsBackend } from "@earendil-works/pi-roam/v1/server/vcs";
import { CLOUD_FILES, isSessionFolder } from "./cloud-machine.ts";
import { cloudPlugin } from "./plugin.ts";

/** How deep below a session's folder a repository may be. */
const DEPTH = 4; // agent-default (not a user rule): 2026-12-22
const FIND = `find . -mindepth 2 -maxdepth ${DEPTH} -name node_modules -prune -o -name .git -printf '%T@ %h\\n' -prune | sort -rn | head -n 1`;

/**
 * Shows the repository a cloud session works in when its folder is none itself: agents clone into a folder of their
 * own. Of several, the one last worked in.
 */
export function serveCloudRepositories(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, cloudPlugin.id("repositories"), (self) => {
		const backends = self.registry(VcsBackends);
		vcsBackend(
			self,
			cloudRepositories(() => {
				const git = backends.value.get("git")?.value;
				if (git === undefined) throw new Error("Pi's Git plugin is off.");
				return git;
			}),
		);
	});
}

export function cloudRepositories(git: () => VcsBackend): VcsBackend {
	return {
		name: cloudPlugin.id("repositories"),
		priority: -1,
		root: async (env, folder, context) => {
			if (env.id !== CLOUD_FILES || !isSessionFolder(folder)) return undefined;
			const found = await lastWorkedIn(env, folder, context);
			return found === undefined ? undefined : git().root(env, found, context);
		},
		stack: (...args) => git().stack(...args),
		files: (...args) => git().files(...args),
		patch: (...args) => git().patch(...args),
	};
}

async function lastWorkedIn(env: ExecutionEnv, folder: string, context: Context): Promise<FolderPath | undefined> {
	let output = "";
	const onOutput = (text: string) => {
		output += text;
	};
	const ran = await env.exec(FIND, { cwd: folder, timeout: 15_000, onOutput }, context);
	if (!ran.ok) throw ran.error;
	const path = /^\S+ \.\/(.+)$/m.exec(output)?.[1];
	// Below a placed folder, and no link: `find` follows none.
	return path === undefined ? undefined : (`${folder}/${path}` as FolderPath);
}
