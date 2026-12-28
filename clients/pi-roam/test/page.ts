import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Pi Roam refuses to load a plugin containing Pi's own plugins, as our node_modules does.
const root = join(import.meta.dirname, "..");
const dir = mkdtempSync(join(tmpdir(), "pi-cloud-test-"));
const cwd = join(dir, "cloud");
const modules = join(root, "node_modules");
try {
	symlinkSync(modules, join(dir, "node_modules"), "junction");
	cpSync(root, cwd, { recursive: true, filter: (path) => path !== modules });
	execFileSync(
		process.execPath,
		[
			"--disable-warning=ExperimentalWarning",
			"--import",
			"@earendil-works/pi-roam/v1/testing/register",
			"--test",
			"--test-timeout=120000",
			"--test-force-exit",
			"test/*.test.tsx",
		],
		{ cwd, stdio: "inherit" },
	);
} finally {
	rmSync(dir, { recursive: true, force: true });
}
