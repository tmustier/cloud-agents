import { unpackPackages } from "./remote-bootstrap";
import { SQUASH_TOOLS } from "./sailbox-bootstrap";
import { isJsonObject, tryParseJsonObject } from "./parse";
import { FROM, HELD, LAYERS, RETURNED, SET_UP } from "./project";

export type ProjectImage = {
  id: string;
  size: number;
  commit: string;
  platform: string;
  outside?: string;
};

export const projectImageKey = (owner: string, id: string) => `project-images/${owner}/${id}.sqfs`;

export const LAYER = `${LAYERS}/upper`;
export const IMAGE_FILE = `${LAYERS}/image.sqfs`;
const BASE = `${LAYERS}/base`;
const FROZEN = `${LAYERS}/frozen`;
const MADE = `${LAYERS}/made`;

export function parseProjectImage(text: string): ProjectImage | undefined {
  const parsed = tryParseJsonObject(text);
  if (!isJsonObject(parsed)) {
    return undefined;
  }
  const { id, size, commit, platform, outside } = parsed;
  return typeof id === "string" &&
    typeof size === "number" &&
    typeof commit === "string" &&
    typeof platform === "string"
    ? { id, size, commit, platform, ...(typeof outside === "string" && { outside }) }
    : undefined;
}

// A renamed folder of the image is a link to its old name, which the archive keeps; without that, npm could not rename
// one. A file whose mode alone changed is copied whole, as the archive could not tell it from an empty one.
const OVERLAY = "redirect_dir=on,metacopy=off,index=off";

export const MOUNT = `
if [ -e ${LAYERS}/folder ]; then
  folder=$(cat ${LAYERS}/folder)
  [ ! -e ${IMAGE_FILE} ] || mountpoint -q ${LAYERS}/image || mount -t squashfs -o loop,ro ${IMAGE_FILE} ${LAYERS}/image
  mountpoint -q "$folder" || mount -t overlay workspace -o "lowerdir=$(cat ${LAYERS}/lower),upperdir=${LAYER},workdir=${LAYERS}/work,${OVERLAY}" "$folder"
fi`;

const PLATFORM = `echo "$(uname -m), $(getconf GNU_LIBC_VERSION), node $(node --version), $(python3 --version)"`;

export const READ_BASE = `cat ${BASE} 2>/dev/null || true`;

export const PREPARE_LAYER = `set -e
for at in "$(cat ${LAYERS}/folder 2>/dev/null)" ${LAYERS}/image; do
  ! mountpoint -q "$at" || umount "$at"
done
rm -rf ${LAYERS}
mkdir -p ${LAYERS}/image ${LAYER} ${LAYERS}/work`;

// For machines whose kernel can't mount squashfs. FUSE read a whole workspace in 80 s on Sailbox, and unpacking it took 4 s.
const UNSQUASHFS = `${SQUASH_TOOLS}/usr/bin/unsquashfs`;

export const OPEN_IMAGE = `set -e
if [ -x ${UNSQUASHFS} ]; then
  LD_LIBRARY_PATH=${SQUASH_TOOLS}/lib/x86_64-linux-gnu ${UNSQUASHFS} -quiet -no-progress -no-xattrs -force -dest ${LAYERS}/image ${IMAGE_FILE} >&2
  rm ${IMAGE_FILE}
else
  mount -t squashfs -o loop,ro ${IMAGE_FILE} ${LAYERS}/image
fi
if [ -n "$NEW" ]; then
  chmod --reference=${LAYERS}/image ${LAYER}
  touch --reference=${LAYERS}/image ${LAYER}
fi
echo ${LAYERS}/image > ${LAYERS}/lower
echo "$FOLDER" > ${LAYERS}/folder
echo "$IMAGE" > ${BASE}
${MOUNT}
if [ -z "$OUTSIDE" ] && [ "$(${PLATFORM})" = "$PLATFORM" ]; then echo "$COMMIT" > ${SET_UP}; fi
if [ -n "$NEW" ]; then echo "$NEW" > ${FROM}; else touch ${RETURNED}; fi`;

export const FREEZE = `set -e
if [ ! -e ${HELD} ]; then
  echo "the project did not wait" >&2
  exit 1
fi
if find /proc/[0-9]*/cwd /proc/[0-9]*/fd -lname "$FOLDER*" -print -quit 2>/dev/null | grep -q .; then
  echo "a program still uses the folder" >&2
  exit 1
fi
mkdir -p ${LAYERS}/next
if [ -e ${LAYERS}/folder ]; then
  umount "$FOLDER"
  mv ${LAYER} ${FROZEN}
  lower="${FROZEN}:$(cat ${LAYERS}/lower)"
else
  mv "$FOLDER" ${FROZEN}
  mkdir "$FOLDER"
  lower=${FROZEN}
fi
rm -rf ${BASE} ${LAYERS}/work
mkdir ${LAYER} ${LAYERS}/work
chmod --reference=${FROZEN} ${LAYER}
touch --reference=${FROZEN} ${LAYER}
echo "$lower" > ${LAYERS}/lower
echo "$FOLDER" > ${LAYERS}/folder
echo "$ID" > ${MADE}
${MOUNT}
${PLATFORM}`;

// agent-default (not a user rule): 2027-01-01 — zstd's fastest level; the next one saved little for its time.
export const PACK_IMAGE = `set -e
[ "$(cat ${MADE})" = "$ID" ]
tools=${LAYERS}/tools
trap 'rm -rf ${LAYERS}/next.sqfs ${LAYERS}/tools; ! mountpoint -q ${LAYERS}/next || umount ${LAYERS}/next' EXIT
${unpackPackages("$tools")}
from=${FROZEN}
if grep -q : ${LAYERS}/lower; then
  from=${LAYERS}/next
  mount -t overlay workspace-image -o "ro,lowerdir=$(cat ${LAYERS}/lower),${OVERLAY}" $from
fi
LD_LIBRARY_PATH=$tools/lib/x86_64-linux-gnu PATH="$tools/usr/bin:$PATH" nice -n 10 mksquashfs $from ${LAYERS}/next.sqfs -comp zstd -Xcompression-level 1 -noappend -no-xattrs -no-progress -quiet >&2
cat ${LAYERS}/next.sqfs
printf '\\narchive-bytes:%s\\n' "$(stat -c %s ${LAYERS}/next.sqfs)" >&2`;

export const REBASE = `[ "$(cat ${MADE})" = "$ID" ] && echo "$IMAGE" > ${BASE}.new && mv ${BASE}.new ${BASE}`;
