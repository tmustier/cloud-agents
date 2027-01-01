import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { PointerEvent as ReactPointerEvent, WheelEvent as ReactWheelEvent } from "react";
import type { MapAnchor, MapCategory, MapPlace } from "../src/map-view.ts";
import { mapTileAttribution, onMapTileAttribution } from "./api.ts";
import { useColorScheme } from "./color-scheme.ts";

const TILE = 256;
// agent-default (not a user rule): 2026-12-27
const MIN_ZOOM = 2;
// agent-default (not a user rule): 2026-12-27
const MAX_ZOOM = 18;
// agent-default (not a user rule): 2026-12-27 — comfortable neighbourhood zoom for a single place.
const SINGLE_ZOOM = 15.2;
const EARTH_CIRCUMFERENCE_M = 40_075_016.686;

const MAX_LAT = 85.05112878;

const clampLat = (lat: number) => Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
const wrapLng = (lng: number) => ((((lng + 180) % 360) + 360) % 360) - 180;
const clampZoom = (zoom: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));

function isElement(value: EventTarget | null): value is Element {
  return value !== null && "closest" in value && typeof value.closest === "function";
}

function isInside(target: EventTarget | null, selector: string): boolean {
  return isElement(target) && target.closest(selector) !== null;
}

function project(lat: number, lng: number, zoom: number) {
  const scale = TILE * 2 ** zoom;
  const x = ((lng + 180) / 360) * scale;
  const rad = (clampLat(lat) * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * scale;
  return { x, y };
}

function unproject(x: number, y: number, zoom: number) {
  const scale = TILE * 2 ** zoom;
  const lng = wrapLng((x / scale) * 360 - 180);
  const n = Math.PI - (2 * Math.PI * y) / scale;
  const lat = clampLat((180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))));
  return { lat, lng };
}

type Camera = { lat: number; lng: number; zoom: number };

/** Explicit pointer interaction phase for `SlippyMap`. */
export type MapPointerPhase = "idle" | "panning" | "pinching";

type MapInteraction =
  | { readonly phase: "idle" }
  | {
      readonly phase: "panning";
      readonly startCenter: { x: number; y: number };
      readonly startCamera: Camera;
      moved: boolean;
    }
  | {
      readonly phase: "pinching";
      readonly startCenter: { x: number; y: number };
      readonly startDist: number;
      readonly startCamera: Camera;
      moved: boolean;
    };

function capturePointer(element: HTMLElement, pointerId: number): void {
  try {
    element.setPointerCapture(pointerId);
  } catch {
    // Pointer may already have been released or not be capturable in this environment.
  }
}

function mapPadding(
  width: number,
  height: number,
  expanded: boolean,
  hasFilters: boolean,
  hasPicked: boolean,
) {
  if (!expanded) {
    const narrow = width < 520;
    return {
      left: Math.max(28, Math.min(48, width * 0.1)),
      right: narrow
        ? Math.max(46, Math.min(64, width * 0.14))
        : Math.max(60, Math.min(82, width * 0.18)),
      top: Math.max(30, Math.min(48, height * 0.2)),
      bottom: Math.max(28, Math.min(46, height * 0.18)),
    };
  }
  const narrow = width < 680;
  const pickedExtra = hasPicked ? 58 : 0;
  return {
    left: Math.max(30, Math.min(56, width * 0.1)),
    right: narrow
      ? Math.max(36, Math.min(56, width * 0.12))
      : Math.max(64, Math.min(88, width * 0.16)),
    top: hasFilters
      ? Math.max(114, Math.min(144, height * 0.2))
      : Math.max(76, Math.min(104, height * 0.14)),
    bottom: Math.max(170, Math.min(220, height * 0.28)) + pickedExtra,
  };
}

function shiftForPadding(
  lat: number,
  lng: number,
  zoom: number,
  pad: { left: number; right: number; top: number; bottom: number },
): Camera {
  const centerWorld = project(lat, lng, zoom);
  const shifted = unproject(
    centerWorld.x + (pad.right - pad.left) / 2,
    centerWorld.y + (pad.bottom - pad.top) / 2,
    zoom,
  );
  return { lat: shifted.lat, lng: shifted.lng, zoom };
}

function fitCamera(
  points: ReadonlyArray<{ lat: number; lng: number }>,
  width: number,
  height: number,
  expanded: boolean,
  hasFilters: boolean,
  hasPicked: boolean,
): Camera {
  const [first] = points;
  if (first === undefined) {
    return { lat: 0, lng: 0, zoom: 2 };
  }
  const pad = mapPadding(width, height, expanded, hasFilters, hasPicked);
  if (points.length === 1) {
    return shiftForPadding(first.lat, first.lng, SINGLE_ZOOM, pad);
  }
  let minLat = first.lat;
  let maxLat = first.lat;
  let minLng = first.lng;
  let maxLng = first.lng;
  for (const point of points) {
    if (point.lat < minLat) {
      minLat = point.lat;
    }
    if (point.lat > maxLat) {
      maxLat = point.lat;
    }
    if (point.lng < minLng) {
      minLng = point.lng;
    }
    if (point.lng > maxLng) {
      maxLng = point.lng;
    }
  }
  const lat = (minLat + maxLat) / 2;
  const lng = (minLng + maxLng) / 2;
  const availW = Math.max(80, width - pad.left - pad.right);
  const availH = Math.max(80, height - pad.top - pad.bottom);
  const topLeft = project(maxLat, minLng, 0);
  const bottomRight = project(minLat, maxLng, 0);
  const spanX = Math.max(1e-6, Math.abs(bottomRight.x - topLeft.x));
  const spanY = Math.max(1e-6, Math.abs(bottomRight.y - topLeft.y));
  const zoom = clampZoom(Math.min(Math.log2(availW / spanX), Math.log2(availH / spanY), 16.2));
  return shiftForPadding(lat, lng, zoom, pad);
}

const DAY_COLORS = [
  "oklch(52% 0.14 235)",
  "oklch(56% 0.15 32)",
  "oklch(50% 0.13 155)",
  "oklch(58% 0.14 75)",
  "oklch(52% 0.14 310)",
  "oklch(52% 0.12 195)",
];

const CATEGORY_COLORS: Readonly<Record<MapCategory, string>> = {
  food: "oklch(56% 0.15 32)",
  drink: "oklch(52% 0.14 310)",
  coffee: "oklch(54% 0.12 62)",
  stay: "oklch(50% 0.12 235)",
  sight: "oklch(50% 0.13 155)",
  shop: "oklch(56% 0.14 355)",
  activity: "oklch(52% 0.14 275)",
  transit: "oklch(48% 0.03 240)",
  other: "oklch(48% 0.075 231.5)",
};

export function pinColor(
  place: MapPlace,
  dayIndex: ReadonlyMap<string, number>,
  byDay: boolean,
): string {
  if (byDay && place.day !== undefined) {
    const index = dayIndex.get(place.day) ?? 0;
    return DAY_COLORS[index % DAY_COLORS.length] ?? CATEGORY_COLORS.other;
  }
  return CATEGORY_COLORS[place.category];
}

export type MapPinItem = {
  place: MapPlace;
  number: number;
  color: string;
};

export type UserLocation = {
  lat: number;
  lng: number;
  accuracy?: number;
};

export type CenterTarget = {
  lat: number;
  lng: number;
  zoom?: number;
  seq: number;
};

type RouteSegment = {
  key: string;
  color: string;
  points: Array<{ lat: number; lng: number }>;
};

export function SlippyMap({
  pins,
  anchor,
  userLocation,
  locating = false,
  locationNote,
  selectedId,
  pickedIds,
  routes,
  fitKey,
  focusTrigger,
  centerTarget,
  interactivePan,
  expanded,
  hasFilters = false,
  hasPicked = false,
  onSelect,
  detailId,
  onToggleDetail,
  onExpand,
  onLocate,
}: {
  pins: ReadonlyArray<MapPinItem>;
  anchor?: MapAnchor;
  userLocation?: UserLocation;
  locating?: boolean;
  locationNote?: string;
  selectedId: string | undefined;
  pickedIds: ReadonlySet<string>;
  routes: ReadonlyArray<RouteSegment>;
  /** Changes when the visible set of pins changes, refitting the viewport. */
  fitKey: string;
  /** Increments when the user explicitly selects a card so the map pans to it. */
  focusTrigger: number;
  /** Explicit camera recenter target (e.g. when tapping "My location"). */
  centerTarget?: CenterTarget;
  /** True when 1-finger touch drag should pan the map (full-screen sheet). */
  interactivePan: boolean;
  expanded: boolean;
  /** True when floating filter pills sit below the full-screen top bar. */
  hasFilters?: boolean;
  /** True when the picked summary footer is open below the full-screen carousel. */
  hasPicked?: boolean;
  onSelect: (id: string) => void;
  /** The place whose details are open, also beside the map. */
  detailId?: string | undefined;
  onToggleDetail?: (id: string) => void;
  onExpand?: () => void;
  onLocate?: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const theme = useColorScheme();
  const attribution = useSyncExternalStore(onMapTileAttribution, mapTileAttribution);
  const [size, setSize] = useState<{ width: number; height: number }>({ width: 360, height: 184 });
  const allPoints = useMemo(() => {
    const pts = pins.map(({ place }) => ({ lat: place.lat, lng: place.lng }));
    if (anchor !== undefined) {
      pts.push({ lat: anchor.lat, lng: anchor.lng });
    }
    return pts;
  }, [pins, anchor]);

  const pad = useMemo(
    () => mapPadding(size.width, size.height, expanded, hasFilters, hasPicked),
    [size.width, size.height, expanded, hasFilters, hasPicked],
  );
  const fitted = useMemo(
    () => fitCamera(allPoints, size.width, size.height, expanded, hasFilters, hasPicked),
    [allPoints, size.width, size.height, expanded, hasFilters, hasPicked],
  );
  const focusedPlace =
    focusTrigger > 0 && selectedId !== undefined
      ? pins.find(({ place }) => place.id === selectedId)?.place
      : undefined;
  const cameraKey = `${fitKey}:${focusTrigger}:${focusedPlace?.id ?? ""}:${centerTarget?.seq ?? 0}`;
  const baseCamera = useMemo<Camera>(() => {
    if (centerTarget !== undefined && centerTarget.seq > focusTrigger) {
      return shiftForPadding(
        centerTarget.lat,
        centerTarget.lng,
        centerTarget.zoom ?? Math.max(fitted.zoom, SINGLE_ZOOM),
        pad,
      );
    }
    if (focusedPlace !== undefined) {
      return shiftForPadding(
        focusedPlace.lat,
        focusedPlace.lng,
        Math.max(fitted.zoom, Math.min(15.2, fitted.zoom + 0.5)),
        pad,
      );
    }
    return fitted;
  }, [centerTarget, focusTrigger, focusedPlace, fitted, pad]);

  const [manual, setManual] = useState<{ key: string; camera: Camera }>();
  const camera = manual?.key === cameraKey ? manual.camera : baseCamera;
  const [dragging, setDragging] = useState(false);

  const setCamera = useCallback(
    (next: Camera | ((current: Camera) => Camera)) => {
      setManual((prev) => {
        const current = prev?.key === cameraKey ? prev.camera : baseCamera;
        return { key: cameraKey, camera: typeof next === "function" ? next(current) : next };
      });
    },
    [cameraKey, baseCamera],
  );

  useEffect(() => {
    const element = box.current;
    if (element === null) {
      return undefined;
    }
    const update = () => {
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSize({ width: rect.width, height: rect.height });
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const fitAll = useCallback(() => {
    setCamera(fitted);
  }, [fitted, setCamera]);

  const pointers = useRef(new Map<number, { x: number; y: number; type: string }>());
  const tapStart = useRef<{ x: number; y: number; time: number }>(undefined);
  const interaction = useRef<MapInteraction>({ phase: "idle" });

  useEffect(
    () => () => {
      pointers.current.clear();
      interaction.current = { phase: "idle" };
    },
    [],
  );

  const zoomAt = useCallback(
    (delta: number, clientX?: number, clientY?: number) => {
      const element = box.current;
      const rect = element?.getBoundingClientRect();
      setCamera((now) => {
        const nextZoom = clampZoom(now.zoom + delta);
        if (
          nextZoom === now.zoom ||
          rect === undefined ||
          clientX === undefined ||
          clientY === undefined
        ) {
          return { ...now, zoom: nextZoom };
        }
        const offsetX = clientX - rect.left - rect.width / 2;
        const offsetY = clientY - rect.top - rect.height / 2;
        const centerWorld = project(now.lat, now.lng, now.zoom);
        const targetLatLng = unproject(centerWorld.x + offsetX, centerWorld.y + offsetY, now.zoom);
        const targetNext = project(targetLatLng.lat, targetLatLng.lng, nextZoom);
        const nextCenter = unproject(targetNext.x - offsetX, targetNext.y - offsetY, nextZoom);
        return { lat: nextCenter.lat, lng: nextCenter.lng, zoom: nextZoom };
      });
    },
    [setCamera],
  );

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (isInside(event.target, "button")) {
      return;
    }
    if (!expanded && onExpand !== undefined) {
      tapStart.current = { x: event.clientX, y: event.clientY, time: Date.now() };
    }
    if (event.isPrimary) {
      // Whatever was down before has left, though iOS may not have said so.
      pointers.current.clear();
      interaction.current = { phase: "idle" };
      setDragging(false);
    }
    pointers.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      type: event.pointerType,
    });
    const entries = [...pointers.current.entries()];
    const first = entries[0];
    const second = entries[1];
    if (first !== undefined && second !== undefined) {
      capturePointer(event.currentTarget, first[0]);
      capturePointer(event.currentTarget, second[0]);
      interaction.current = {
        phase: "pinching",
        startCenter: {
          x: (first[1].x + second[1].x) / 2,
          y: (first[1].y + second[1].y) / 2,
        },
        startDist: Math.hypot(second[1].x - first[1].x, second[1].y - first[1].y),
        startCamera: camera,
        moved: true,
      };
      setDragging(true);
      return;
    }
    if (first !== undefined) {
      if (first[1].type === "touch" && !interactivePan) {
        return;
      }
      capturePointer(event.currentTarget, first[0]);
      interaction.current = {
        phase: "panning",
        startCenter: { x: first[1].x, y: first[1].y },
        startCamera: camera,
        moved: false,
      };
      setDragging(true);
    }
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (
      tapStart.current !== undefined &&
      Math.hypot(event.clientX - tapStart.current.x, event.clientY - tapStart.current.y) > 8
    ) {
      tapStart.current = undefined;
    }
    const existing = pointers.current.get(event.pointerId);
    if (existing === undefined) {
      return;
    }
    pointers.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      type: existing.type,
    });
    const current = interaction.current;
    if (current.phase === "idle") {
      return;
    }
    const pts = [...pointers.current.values()];
    const first = pts[0];
    const second = pts[1];
    if (current.phase === "pinching" && first !== undefined && second !== undefined) {
      if (current.startDist <= 8) {
        return;
      }
      const center = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
      const dist = Math.hypot(second.x - first.x, second.y - first.y);
      const nextZoom = clampZoom(
        current.startCamera.zoom + Math.log2(Math.max(0.2, dist / current.startDist)),
      );
      const world = project(current.startCamera.lat, current.startCamera.lng, nextZoom);
      const next = unproject(
        world.x - (center.x - current.startCenter.x),
        world.y - (center.y - current.startCenter.y),
        nextZoom,
      );
      setCamera({ lat: next.lat, lng: next.lng, zoom: nextZoom });
      return;
    }
    if (current.phase === "panning" && first !== undefined) {
      const dx = first.x - current.startCenter.x;
      const dy = first.y - current.startCenter.y;
      if (Math.hypot(dx, dy) > 3) {
        current.moved = true;
      }
      const world = project(
        current.startCamera.lat,
        current.startCamera.lng,
        current.startCamera.zoom,
      );
      const next = unproject(world.x - dx, world.y - dy, current.startCamera.zoom);
      setCamera({ lat: next.lat, lng: next.lng, zoom: current.startCamera.zoom });
    }
  };

  const endPointer = (event: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
    const start = tapStart.current;
    tapStart.current = undefined;
    const current = interaction.current;
    const hadMoved = current.phase !== "idle" && current.moved;
    const wasTap =
      !cancelled &&
      !expanded &&
      onExpand !== undefined &&
      start !== undefined &&
      !isInside(event.target, "button") &&
      Date.now() - start.time < 400 &&
      Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 8 &&
      !hadMoved;

    if (pointers.current.has(event.pointerId)) {
      pointers.current.delete(event.pointerId);
      const remaining = [...pointers.current.values()];
      const first = remaining[0];
      const second = remaining[1];
      if (first !== undefined && second !== undefined) {
        interaction.current = {
          phase: "pinching",
          startCenter: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 },
          startDist: Math.hypot(second.x - first.x, second.y - first.y),
          startCamera: camera,
          moved: true,
        };
      } else if (first !== undefined && (interactivePan || first.type !== "touch")) {
        interaction.current = {
          phase: "panning",
          startCenter: { x: first.x, y: first.y },
          startCamera: camera,
          moved: true,
        };
      } else {
        interaction.current = { phase: "idle" };
        setDragging(false);
      }
    }
    if (wasTap) {
      onExpand();
    }
  };

  const onWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (!expanded && !event.ctrlKey && !event.metaKey) {
      return;
    }
    event.preventDefault();
    const step = event.deltaY < 0 ? 0.6 : -0.6;
    zoomAt(step, event.clientX, event.clientY);
  };

  const tileZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(camera.zoom)));
  const scale = 2 ** (camera.zoom - tileZoom);
  const centerWorld = project(camera.lat, camera.lng, camera.zoom);
  const centerTileWorld = project(camera.lat, camera.lng, tileZoom);
  const tilePx = TILE * scale;
  const maxIndex = 2 ** tileZoom;

  const minTileX = Math.floor((centerTileWorld.x - size.width / (2 * scale)) / TILE) - 1;
  const maxTileX = Math.floor((centerTileWorld.x + size.width / (2 * scale)) / TILE) + 1;
  const minTileY = Math.max(
    0,
    Math.floor((centerTileWorld.y - size.height / (2 * scale)) / TILE) - 1,
  );
  const maxTileY = Math.min(
    maxIndex - 1,
    Math.floor((centerTileWorld.y + size.height / (2 * scale)) / TILE) + 1,
  );

  const tiles: Array<{ key: string; src: string; left: number; top: number }> = [];
  for (let ty = minTileY; ty <= maxTileY; ty++) {
    for (let tx = minTileX; tx <= maxTileX; tx++) {
      const wrappedX = ((tx % maxIndex) + maxIndex) % maxIndex;
      const left = size.width / 2 + (tx * TILE - centerTileWorld.x) * scale;
      const top = size.height / 2 + (ty * TILE - centerTileWorld.y) * scale;
      tiles.push({
        key: `${theme}-${tileZoom}-${tx}-${ty}`,
        src: `/api/tiles/${theme}/${tileZoom}/${wrappedX}/${ty}`,
        left,
        top,
      });
    }
  }

  const toScreen = (lat: number, lng: number) => {
    const pt = project(lat, lng, camera.zoom);
    return {
      x: size.width / 2 + (pt.x - centerWorld.x),
      y: size.height / 2 + (pt.y - centerWorld.y),
    };
  };

  const selectedPin = pins.find(({ place }) => place.id === selectedId);
  const selectedScreen =
    selectedPin === undefined ? undefined : toScreen(selectedPin.place.lat, selectedPin.place.lng);

  const userScreen =
    userLocation === undefined ? undefined : toScreen(userLocation.lat, userLocation.lng);
  const userAccuracyPx = useMemo(() => {
    if (userLocation?.accuracy === undefined || userLocation.accuracy <= 0) {
      return 34;
    }
    const cosLat = Math.max(0.1, Math.cos((clampLat(userLocation.lat) * Math.PI) / 180));
    const metersPerPx = (EARTH_CIRCUMFERENCE_M * cosLat) / (TILE * 2 ** camera.zoom);
    return Math.max(24, Math.min(180, (userLocation.accuracy / metersPerPx) * 2));
  }, [userLocation, camera.zoom]);

  return (
    <div
      ref={box}
      className="slippy"
      data-theme={theme}
      data-pan={interactivePan ? "free" : "inline"}
      data-expanded={expanded ? "" : undefined}
      data-dragging={dragging ? "" : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => endPointer(event, false)}
      onPointerCancel={(event) => endPointer(event, true)}
      onLostPointerCapture={(event) => {
        if (event.target === event.currentTarget) {
          endPointer(event, true);
        }
      }}
      onWheel={onWheel}
      onDoubleClick={(event) => {
        if (isInside(event.target, "button")) {
          return;
        }
        zoomAt(1, event.clientX, event.clientY);
      }}
    >
      <div className="slippy-tiles" aria-hidden="true">
        {tiles.map((tile) => (
          <img
            key={tile.key}
            src={tile.src}
            alt=""
            draggable={false}
            style={{
              width: Math.ceil(tilePx) + 1,
              height: Math.ceil(tilePx) + 1,
              transform: `translate(${tile.left}px, ${tile.top}px)`,
            }}
          />
        ))}
      </div>

      {routes.length > 0 && (
        <svg
          className="slippy-routes"
          viewBox={`0 0 ${size.width} ${size.height}`}
          aria-hidden="true"
        >
          {routes.map((route) => {
            if (route.points.length < 2) {
              return null;
            }
            const d = route.points
              .map((pt, index) => {
                const { x, y } = toScreen(pt.lat, pt.lng);
                return `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
              })
              .join(" ");
            return (
              <g key={route.key}>
                <path className="route-halo" d={d} />
                <path className="route-line" d={d} stroke={route.color} />
              </g>
            );
          })}
        </svg>
      )}

      <div className="slippy-pins">
        {anchor !== undefined &&
          (() => {
            const pos = toScreen(anchor.lat, anchor.lng);
            return (
              <div
                className="pin-anchor"
                title={anchor.note === undefined ? anchor.name : `${anchor.name} · ${anchor.note}`}
                style={{ transform: `translate(${pos.x}px, ${pos.y}px)` }}
              >
                <span className="pin-anchor-dot" aria-label={`Base: ${anchor.name}`}>
                  <svg
                    width="10"
                    height="10"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <path d="M12 3 3 10.5V21h6.5v-6h5v6H21V10.5z" />
                  </svg>
                </span>
              </div>
            );
          })()}

        {userScreen !== undefined && (
          <div
            className="pin-user"
            aria-label="Your location"
            title="Your location"
            style={{ transform: `translate(${userScreen.x}px, ${userScreen.y}px)` }}
          >
            <span
              className="pin-user-ring"
              style={{ width: userAccuracyPx, height: userAccuracyPx }}
              aria-hidden="true"
            />
            <span className="pin-user-dot" aria-hidden="true" />
          </div>
        )}

        {pins.map(({ place, number, color }) => {
          const pos = toScreen(place.lat, place.lng);
          const isSelected = place.id === selectedId;
          const isPicked = pickedIds.has(place.id);
          return (
            <button
              key={place.id}
              type="button"
              className="map-pin"
              data-selected={isSelected ? "" : undefined}
              data-picked={isPicked ? "" : undefined}
              aria-label={`${number}. ${place.name}${place.area ? `, ${place.area}` : ""}`}
              aria-pressed={isSelected}
              style={{
                transform: `translate(${pos.x}px, ${pos.y}px)`,
                ["--pin-color" as string]: color,
              }}
              onClick={() => {
                if (isSelected && onToggleDetail !== undefined) {
                  onToggleDetail(place.id);
                } else {
                  onSelect(place.id);
                }
              }}
            >
              <span className="map-pin-badge">{number}</span>
              {isPicked && (
                <span className="map-pin-check" aria-hidden="true">
                  ✓
                </span>
              )}
            </button>
          );
        })}

        {expanded &&
          selectedPin !== undefined &&
          selectedScreen !== undefined &&
          selectedScreen.x > -40 &&
          selectedScreen.x < size.width + 40 &&
          selectedScreen.y > pad.top - 12 &&
          selectedScreen.y < size.height - pad.bottom + 24 && (
            <button
              type="button"
              className="pin-callout"
              aria-label={`View details for ${selectedPin.place.name}`}
              style={{
                transform: `translate(${Math.max(96, Math.min(size.width - 96, selectedScreen.x))}px, ${Math.max(pad.top + 8, selectedScreen.y - 24)}px)`,
              }}
              aria-expanded={selectedPin.place.id === detailId}
              onClick={() => onToggleDetail?.(selectedPin.place.id)}
            >
              <strong>{selectedPin.place.name}</strong>
              {onToggleDetail !== undefined && (
                <span className="pin-callout-more" aria-hidden="true">
                  ›
                </span>
              )}
            </button>
          )}
      </div>

      <div className="slippy-controls">
        {!expanded && onExpand !== undefined && (
          <button
            type="button"
            className="map-ctrl map-ctrl-expand"
            aria-label="Expand map"
            title="Full screen map"
            onClick={onExpand}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="15 3 21 3 21 9" />
              <polyline points="9 21 3 21 3 15" />
              <line x1="21" y1="3" x2="14" y2="10" />
              <line x1="3" y1="21" x2="10" y2="14" />
            </svg>
          </button>
        )}
        {onLocate !== undefined && (
          <button
            type="button"
            className="map-ctrl map-ctrl-locate"
            data-active={userLocation !== undefined ? "" : undefined}
            data-locating={locating ? "" : undefined}
            aria-label="Show my location"
            title="My location"
            onClick={onLocate}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill={userLocation !== undefined ? "currentColor" : "none"}
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polygon points="3 11 22 2 13 21 11 13 3 11" />
            </svg>
          </button>
        )}
        <button
          type="button"
          className="map-ctrl map-ctrl-zoom"
          aria-label="Zoom in"
          onClick={() => zoomAt(1)}
        >
          +
        </button>
        <button
          type="button"
          className="map-ctrl map-ctrl-zoom"
          aria-label="Zoom out"
          onClick={() => zoomAt(-1)}
        >
          −
        </button>
        <button
          type="button"
          className="map-ctrl map-ctrl-fit"
          aria-label="Fit all places"
          title="Fit all"
          onClick={fitAll}
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="12" cy="12" r="3" />
            <path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
          </svg>
        </button>
      </div>

      {locationNote !== undefined && (
        <div className="slippy-toast" role="status">
          {locationNote}
        </div>
      )}
      {attribution !== "" && <span className="slippy-attr">{attribution}</span>}
    </div>
  );
}
