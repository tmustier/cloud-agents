/** Packs a portable backup. Only project machines run .agents/setup on an image restore. */
export function packWorkspace(
  folder: string,
  marker: string,
  archive: string,
  project: boolean,
  slot: number,
): string {
  // agent-default (not a user rule): 2026-12-28 — ignored tool caches and locked installs rebuilt by project setup.
  // GNU tar exits with 1 when a file changed while it read it. Save that archive but don't reuse it.
  return `
mkdir -p ${folder} && cd ${folder} && echo ${slot} > ${marker}.new || exit
exclusions() {
  [ -e .git ] || return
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
}
nice -n 10 tar --anchored --no-wildcards --exclude-from=<(exclusions) -cf - . | nice -n 10 zstd -1 -q > ${archive}
codes=("\${PIPESTATUS[@]}")
if [ "\${codes[0]}" = 1 ]; then rm -f ${marker}.new; fi
[ "\${codes[0]}" -le 1 ] && [ "\${codes[1]}" = 0 ] && stat -c %s ${archive}`;
}
