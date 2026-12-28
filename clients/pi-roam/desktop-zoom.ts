/*
 * Adapted from badlogic/pi-roam-computer-use (MIT License).
 */

import type { Point } from "./desktop-two-fingers.ts";

export type Zoom = { readonly scale: number; readonly x: number; readonly y: number };
export type Size = { readonly width: number; readonly height: number };
export type Room = { readonly pane: Size; readonly picture: Size };

export const UNZOOMED: Zoom = { scale: 1, x: 0, y: 0 };
const ZOOM_MAX = 6;
const HARDLY = 1.03;
const EDGE = 0.15;

function held(value: number, least: number, most: number, give: number): number {
	const inside = Math.min(Math.max(value, least), most);
	const beyond = value - inside;
	return give === 0 ? inside : inside + (Math.sign(beyond) * give * Math.abs(beyond)) / (Math.abs(beyond) + 2 * give);
}

const most = (length: number, room: number): number => Math.abs(length - room) / 2;
const placed = (spot: number, length: number, scale: number, shift: number) => (spot - 0.5) * length * scale + shift;

export function resting(zoom: Zoom, { pane, picture }: Room): Zoom {
	if (zoom.scale < HARDLY) return UNZOOMED;
	const scale = Math.min(zoom.scale, ZOOM_MAX);
	const less = scale / zoom.scale;
	const x = most(picture.width * scale, pane.width);
	const y = most(picture.height * scale, pane.height);
	return { scale, x: held(zoom.x * less, -x, x, 0), y: held(zoom.y * less, -y, y, 0) };
}

export function pinched(start: Zoom, from: Point, to: Point, scale: number, { pane, picture }: Room): Zoom {
	const next = held(start.scale * scale, 1, ZOOM_MAX, start.scale * scale < 1 ? 0.25 : 1);
	const grown = next / start.scale;
	const along = (shift: number, a: number, b: number, length: number, room: number) => {
		const limit = most(length * next, room) + (room / 2) * Math.min(1, Math.abs(Math.log(grown)));
		return held(b - (a - shift) * grown, -limit, limit, room / 6);
	};
	return {
		scale: next,
		x: along(start.x, from.x, to.x, picture.width, pane.width),
		y: along(start.y, from.y, to.y, picture.height, pane.height),
	};
}

/** Shifts zoomed view just enough to keep normalized `spot` (0..1) inside the viewport edges. */
export function followed(zoom: Zoom, spot: Point, room: Room): Zoom {
	const along = (shift: number, at: number, length: number, pane: number) => {
		if (length * zoom.scale <= pane) return shift;
		const from = placed(at, length, zoom.scale, shift);
		const far = pane * (0.5 - EDGE);
		return shift + held(from, -far, far, 0) - from;
	};
	const { pane, picture } = room;
	return resting(
		{
			scale: zoom.scale,
			x: along(zoom.x, spot.x, picture.width, pane.width),
			y: along(zoom.y, spot.y, picture.height, pane.height),
		},
		room,
	);
}
