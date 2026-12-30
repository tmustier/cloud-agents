function workspaceExclusions(project: boolean): string {
  // agent-default (not a user rule): 2026-12-28 — ignored tool caches and locked installs rebuilt by project setup.
  return `
exclusions() {
  [ -e .git ] || return 0
  while IFS= read -r -d '' dir; do
    case "$dir" in
      node_modules/|*/node_modules/)
        ${
          project
            ? `parent=\${dir%node_modules/}
        [[ -f .agents/setup && -f "$parent"package.json ]] || continue
        [[ ( -f "$dir".package-lock.json && -f "$parent"package-lock.json ) ||
           ( -f "$dir".modules.yaml && -f "$parent"pnpm-lock.yaml ) ]] || continue`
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
  folder: string,
  marker: string,
  project: boolean,
  slot: number,
  wholeMachine: boolean,
): string {
  return `
cd ${folder} && [[ -f ${marker} ]] && mapfile -t saved < ${marker} && [[ "\${saved[0]}" = ${slot} ]] || exit 1
prune=()
${
  wholeMachine
    ? ""
    : `
${workspaceExclusions(project)}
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
  folder: string,
  marker: string,
  project: boolean,
  slot: number,
): string {
  // GNU tar exits with 1 when a file changed while it read it. Save that archive but don't reuse it.
  return `
mkdir -p ${folder} && cd ${folder} && touch ${marker}.start || exit
${workspaceExclusions(project)}
excluded=$(exclusions) || exit
{ echo ${slot} && if [[ -n "$excluded" ]]; then printf '%s\\n' "$excluded"; fi; } > ${marker}.new && touch -r ${marker}.start ${marker}.new || exit
exec 3> >(bytes=$(wc -c) && printf '\\narchive-bytes:%s\\n' "$bytes" >&2) || exit
counter=$!
nice -n 10 tar --anchored --no-wildcards --exclude-from=<(printf '%s\\n' "$excluded") -cf - . | nice -n 10 zstd -1 -q | tee /dev/fd/3
codes=("\${PIPESTATUS[@]}")
exec 3>&-
wait "$counter" || exit
if [ "\${codes[0]}" = 1 ]; then rm -f ${marker}.new; fi
[ "\${codes[0]}" -le 1 ] && [ "\${codes[1]}" = 0 ] && [ "\${codes[2]}" = 0 ]`;
}
