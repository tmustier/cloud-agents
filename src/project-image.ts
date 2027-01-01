import { unpackPackages } from "./remote-bootstrap";
import { SQUASH_TOOLS } from "./sailbox-bootstrap";
import { isJsonObject, tryParseJsonObject } from "./parse";
import { FROM, HELD, LAYERS, RETURNED, SET_UP } from "./project";

/** A repository's workspace as it was right after it was prepared, before any agent worked in it: one squashfs file. */
export type ProjectImage = {
  id: string;
  size: number;
  /** What was checked out and set up. */
  commit: string;
  /** What its installed packages may depend on. */
  platform: string;
  /** A file its setup wrote outside the workspace, which an image lacks, so that setup runs on every machine. */
  outside?: string;
};

export const projectImageKey = (owner: string, id: string) => `project-images/${owner}/${id}.sqfs`;

/** What the agent changed on top of the image: the part of its workspace that its backups hold. */
export const LAYER = `${LAYERS}/upper`;
export const IMAGE_FILE = `${LAYERS}/image.sqfs`;
/** The image that LAYER is on, as JSON. Missing while the machine's own image is still being made. */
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

/** Puts the workspace together from its image and layer, unless it is, as after a start from a container's snapshot. */
export const MOUNT = `
if [ -e ${LAYERS}/folder ]; then
  folder=$(cat ${LAYERS}/folder)
  [ ! -e ${IMAGE_FILE} ] || mountpoint -q ${LAYERS}/image || mount -t squashfs -o loop,ro ${IMAGE_FILE} ${LAYERS}/image
  mountpoint -q "$folder" || mount -t overlay workspace -o "lowerdir=$(cat ${LAYERS}/lower),upperdir=${LAYER},workdir=${LAYERS}/work,${OVERLAY}" "$folder"
fi`;

const PLATFORM = `echo "$(uname -m), $(getconf GNU_LIBC_VERSION), node $(node --version), $(python3 --version)"`;

/** Prints JSON, or nothing if the workspace is not on an image that others can have. */
export const READ_BASE = `cat ${BASE} 2>/dev/null || true`;

/** Before the layer's files are written and the workspace mounted: as little as an empty layer has. */
export const PREPARE_LAYER = `set -e
for at in "$(cat ${LAYERS}/folder 2>/dev/null)" ${LAYERS}/image; do
  ! mountpoint -q "$at" || umount "$at"
done
rm -rf ${LAYERS}
mkdir -p ${LAYERS}/image ${LAYER} ${LAYERS}/work`;

/** There where the kernel can't mount squashfs. FUSE read a whole workspace in 80 s on Sailbox, and unpacking it took 4 s. */
const UNSQUASHFS = `${SQUASH_TOOLS}/usr/bin/unsquashfs`;

/** Opens the image in $IMAGE, with the layer that is there, as $FOLDER; $NEW says what a new agent starts from. */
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

/**
 * Keeps the workspace in $FOLDER, just prepared, as it is for image $ID and has the agent work in a layer above it.
 * Prints the platform; fails and changes nothing if the workspace is in use already, by what came after the setup or a
 * program that it left running.
 */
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

/** Writes the image of what FREEZE kept, and then its size on stderr, as the archive of a backup does. Reads the tools' packages. */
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

/** Has backups hold only the layer from now on, as $IMAGE is there for whoever restores them. */
export const REBASE = `[ "$(cat ${MADE})" = "$ID" ] && echo "$IMAGE" > ${BASE}.new && mv ${BASE}.new ${BASE}`;
