import type { Point } from "./desktop-two-fingers.ts";

export const DESKTOP_ASLEEP = '{"type":"desktop-asleep"}';
export const FIELD_OFFER = '{"type":"desktop-fields"}';
export const FIELD_REQUEST = "desktop-fields";

type Rect = readonly [number, number, number, number];

/** Only the geometry of editable areas in the desktop's own pixels, independent of video quality. */
export type DesktopFields = {
	readonly type: "desktop-fields";
	readonly width: number;
	readonly height: number;
	readonly rects: readonly Rect[];
};

function rectangle(value: unknown): value is Rect {
	return Array.isArray(value) && value.length === 4 && value.every(Number.isFinite);
}

export function desktopFields(data: string): DesktopFields | undefined {
	let message: unknown;
	try {
		message = JSON.parse(data);
	} catch {
		return undefined;
	}
	if (
		!message ||
		typeof message !== "object" ||
		!("type" in message) ||
		message.type !== "desktop-fields" ||
		!("rects" in message) ||
		!("width" in message) ||
		!("height" in message)
	)
		return undefined;
	const { width, height, rects } = message;
	if (
		typeof width !== "number" ||
		typeof height !== "number" ||
		!Number.isFinite(width) ||
		!Number.isFinite(height) ||
		width <= 0 ||
		height <= 0 ||
		!Array.isArray(rects)
	)
		return undefined;
	return { type: "desktop-fields", width, height, rects: rects.filter(rectangle) };
}

/** Where a normalized point in the picture would focus an editable element. */
export function hitsField(fields: DesktopFields | undefined, point: Point): boolean {
	if (!fields) return false;
	const x = point.x * fields.width;
	const y = point.y * fields.height;
	return fields.rects.some(
		([left, top, width, height]) => x >= left && x < left + width && y >= top && y < top + height,
	);
}
