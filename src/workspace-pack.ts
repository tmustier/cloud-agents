/** What a program writes in a folder that it can fill again: https://bford.info/cachedir/ */
const CACHE_SIGNATURE = "Signature: 8a477f597d28d172789f06886806bc55";
// agent-default (not a user rule): 2026-12-31 — a smaller cache comes back with the backup, so that Cargo needn't build
// again. Python environments stay whatever their size, as nothing says how to install them again.
const LARGE_CACHE_KB = 1_000_000;

/** What a backup holds: all of the workspace, or the layer that has what differs in it from its project's image. */
export type Packed = {
  folder: string;
  /** The workspace itself. */
  whole: string;
};

/** An overlay's marks of a folder made anew and of one that was renamed, without which a layer says something else. */
export const LAYER_MARKS =
  "--xattrs --xattrs-include=trusted.overlay.opaque --xattrs-include=trusted.overlay.redirect";

function workspaceExclusions({ folder, whole }: Packed, project: boolean): string {
  // agent-default (not a user rule): 2026-12-28 — ignored tool caches and locked installs rebuilt by project setup.
  return `
exclusions() { (ignored) && caches; }
caches() {
  local tag dir signature
  while IFS= read -r -d '' tag; do
    dir=\${tag%/CACHEDIR.TAG}
    read -r -n 43 signature < "$tag"
    [[ "$signature" = '${CACHE_SIGNATURE}' && "$dir" != . && "$dir" != *$'\\n'* && ! -e "$dir"/pyvenv.cfg ]] || continue
    (( $(du -s -B1000 -- "$dir" | cut -f1) > ${LARGE_CACHE_KB} )) || continue
    [[ -z "$(git -c core.fsmonitor=false -C "${whole}/$dir" ls-files -- . 2>/dev/null | head -n 1)" ]] || continue
    printf '%s\\n' "$dir"
  done < <(find . \\( -name .git -o -name node_modules \\) -prune -o -type f -name CACHEDIR.TAG -print0 | sort -z)
}
ignored() {
  cd ${whole} && [ -e .git ] || return 0
  while IFS= read -r -d '' dir; do
    [[ -d ${folder}/"$dir" ]] || continue
    case "$dir" in
      node_modules/|*/node_modules/)
        ${
          project
            ? `parent=\${dir%node_modules/}
        [[ -f .agents/setup && -f "$parent"package.json ]] || continue
        [[ ( -f ${folder}/"$dir".package-lock.json && -f "$parent"package-lock.json ) ||
           ( -f ${folder}/"$dir".modules.yaml && -f "$parent"pnpm-lock.yaml ) ]] || continue`
            : "continue"
        }
        ;;
      .pytest_cache/|*/.pytest_cache/|.mypy_cache/|*/.mypy_cache/|.ruff_cache/|*/.ruff_cache/|.turbo/|*/.turbo/|__pycache__/|*/__pycache__/) ;;
      *) continue ;;
    esac
    [[ "$dir" == *$'\\n'* ]] || printf './%s\\n' "\${dir%/}"
  done < <(git -c core.fsmonitor=false ls-files -z --others --ignored --exclude-standard --directory)
}`;
}

/** Prints a changed path; a failed check also calls for a fresh backup. */
export function workspaceChanges(
  packed: Packed,
  marker: string,
  project: boolean,
  id: string,
  wholeMachine: boolean,
): string {
  return `
cd ${packed.folder} && [[ -f ${marker} ]] && mapfile -t saved < ${marker} && [[ "\${saved[0]}" = ${id} ]] || exit 1
prune=()
${
  wholeMachine
    ? ""
    : `
${workspaceExclusions(packed, project)}
if (( \${#saved[@]} > 1 )); then
  current=$(exclusions) && [[ "$current" = "$(printf '%s\\n' "\${saved[@]:1}")" ]] || exit 1
  while IFS= read -r dir; do
    case "$dir" in
      *'*'*|*'?'*|*'['*|*'\\'*) continue ;;
    esac
    prune+=(-path "$dir" -prune -o)
  done <<< "$current"
fi`
}
find . "\${prune[@]}" -cnewer ${marker} -print -quit`;
}

/** Packs a portable backup. Only project machines run .agents/setup on an image restore. */
export function packWorkspace(
  packed: Packed,
  marker: string,
  project: boolean,
  id: string,
): string {
  return `
${beginBackup(packed, marker, project, id)}
${packArchive(packed, marker, `printf '%s\\n' "$excluded"`)}`;
}

function beginBackup(packed: Packed, marker: string, project: boolean, id: string): string {
  return `
mkdir -p ${packed.folder} && cd ${packed.folder} && touch ${marker}.start || exit
${workspaceExclusions(packed, project)}
excluded=$(exclusions) || exit
{ echo ${id} && if [[ -n "$excluded" ]]; then printf '%s\\n' "$excluded"; fi; } > ${marker}.new && touch -r ${marker}.start ${marker}.new || exit`;
}

function packArchive({ folder, whole }: Packed, marker: string, exclude: string): string {
  // Other formats cut times to whole seconds, after which Cargo builds everything again.
  // GNU tar exits with 1 when a file changed while it read it. Save that archive but don't reuse it.
  return `
exec 3> >(bytes=$(wc -c) && printf '\\narchive-bytes:%s\\n' "$bytes" >&2) || exit
counter=$!
nice -n 10 tar${folder === whole ? "" : ` ${LAYER_MARKS}`} --format=posix --pax-option=delete=atime,delete=ctime --anchored --no-wildcards --exclude-from=<(${exclude}) -cf - . | nice -n 10 zstd -1 -q | tee /dev/fd/3
codes=("\${PIPESTATUS[@]}")
exec 3>&-
wait "$counter" || exit
if [ "\${codes[0]}" = 1 ]; then rm -f ${marker}.new; fi
[ "\${codes[0]}" -le 1 ] && [ "\${codes[1]}" = 0 ] && [ "\${codes[2]}" = 0 ]`;
}

/**
 * Begins a backup that keeps larger files apart: prints them, as `workspace-files.py scan` does, given as $1. Fails
 * without a Python to run it.
 */
export function scanWorkspace(
  packed: Packed,
  marker: string,
  project: boolean,
  id: string,
  cache: string,
  smallest: number,
  most: number,
): string {
  return `
${beginBackup(packed, marker, project, id)}
printf '%s\\n' "$excluded" > ${marker}.excluded || exit
if [ -x /usr/local/bin/workspace-files ]; then
  printf '%s\\n' "$excluded" | nice -n 10 /usr/local/bin/workspace-files scan ${cache} ${smallest} ${most}
else
  printf '%s\\n' "$excluded" | nice -n 10 python3 -I -c "$1" scan ${cache} ${smallest} ${most}
fi`;
}

/** Packs the rest of a backup that scanWorkspace began, leaving out the files named on stdin. */
export function packRest(packed: Packed, marker: string): string {
  return `
cd ${packed.folder} && pieces=$(cat) && excluded=$(cat ${marker}.excluded) || exit
${packArchive(packed, marker, `printf '%s\\n' "$excluded" "$pieces" | grep -v '^$'`)}`;
}

/** Marks the backup reusable only if the tree stayed still from the start of the scan to the end of the archive. */
export function finishBackup(
  packed: Packed,
  marker: string,
  project: boolean,
  id: string,
  changed: boolean,
): string {
  return `bash <<'CHECK'
rm -f ${marker}${changed ? ` ${marker}.new` : ""}
if [[ -f ${marker}.new ]] && found=$(
${workspaceChanges(packed, `${marker}.new`, project, id, false)}
) && [[ -z "$found" ]]; then
  mv ${marker}.new ${marker} && echo whole
else
  rm -f ${marker}.new
fi
CHECK`;
}
