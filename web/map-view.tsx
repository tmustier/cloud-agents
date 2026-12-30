import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  distanceMeters,
  formatDistance,
  googleMapsHref,
  mapAnswerText,
  parseMapView,
} from "../src/map-view.ts";
import type { MapCategory, MapPlace, MapViewSpec } from "../src/map-view.ts";
import { fileUrl } from "./api.ts";
import { fetchForOwner } from "./owner.ts";
import { LiveAnswersContext } from "./live-page.tsx";
import { open as openPicture, VisibleImage } from "./pictures.tsx";
import { pinColor, SlippyMap } from "./slippy-map.tsx";
import type { CenterTarget, UserLocation } from "./slippy-map.tsx";

const CATEGORY_LABELS: Readonly<Record<MapCategory, string>> = {
  food: "Dining",
  drink: "Bar",
  coffee: "Coffee",
  stay: "Stay",
  sight: "Sight",
  shop: "Shop",
  activity: "Activity",
  transit: "Transit",
  other: "Place",
};

// agent-default (not a user rule): 2026-12-28 — brief status pill when location cannot be read.
const LOCATION_TOAST_MS = 3500;
// agent-default (not a user rule): 2026-12-28 — wait for carousel scroll-snap to settle before syncing pin.
const CAROUSEL_SYNC_MS = 90;

function isElement(value: EventTarget | null): value is Element {
  return value !== null && "closest" in value && typeof value.closest === "function";
}

function isInside(target: EventTarget | null, selector: string): boolean {
  return isElement(target) && target.closest(selector) !== null;
}

function hostOf(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./, "");
  } catch {
    return raw;
  }
}

function restoredPicked(state: unknown): Array<string> {
  if (typeof state !== "object" || state === null || !("picked" in state)) {
    return [];
  }
  const raw = state.picked;
  return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
}

function useUserLocation(onCenter: (coords: UserLocation) => void) {
  const [location, setLocation] = useState<UserLocation>();
  const [locating, setLocating] = useState(false);
  const [note, setNote] = useState<string>();
  const watchId = useRef<number | undefined>(undefined);
  const shouldCenter = useRef(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onCenterRef = useRef(onCenter);

  useEffect(() => {
    onCenterRef.current = onCenter;
  }, [onCenter]);

  const showNote = useCallback((message: string) => {
    setNote(message);
    if (toastTimer.current !== undefined) {
      clearTimeout(toastTimer.current);
    }
    toastTimer.current = setTimeout(() => setNote(undefined), LOCATION_TOAST_MS);
  }, []);

  useEffect(() => {
    return () => {
      if (watchId.current !== undefined && typeof navigator !== "undefined") {
        navigator.geolocation?.clearWatch(watchId.current);
      }
      if (toastTimer.current !== undefined) {
        clearTimeout(toastTimer.current);
      }
    };
  }, []);

  const locate = useCallback(() => {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      showNote("Location is unavailable in this browser.");
      return;
    }
    if (location !== undefined && watchId.current !== undefined) {
      onCenterRef.current(location);
      return;
    }
    shouldCenter.current = true;
    setLocating(true);
    setNote(undefined);
    if (watchId.current !== undefined) {
      navigator.geolocation.clearWatch(watchId.current);
    }
    watchId.current = navigator.geolocation.watchPosition(
      (pos) => {
        const next: UserLocation = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          ...(Number.isFinite(pos.coords.accuracy) && { accuracy: pos.coords.accuracy }),
        };
        setLocation(next);
        setLocating(false);
        if (shouldCenter.current) {
          shouldCenter.current = false;
          onCenterRef.current(next);
        }
      },
      (err) => {
        setLocating(false);
        shouldCenter.current = false;
        if (watchId.current !== undefined) {
          navigator.geolocation.clearWatch(watchId.current);
          watchId.current = undefined;
        }
        const message =
          err.code === 1
            ? "Location permission denied."
            : err.code === 3
              ? "Location timed out."
              : "Could not find your location.";
        showNote(message);
      },
      { enableHighAccuracy: true, maximumAge: 30_000, timeout: 12_000 },
    );
  }, [location, showNote]);

  return { location, locating, note, locate };
}

/** A native interactive map, places explorer, or day-by-day itinerary rendered in the conversation. */
function MapScreen({
  id,
  name,
  shared,
  updatedBy,
}: {
  id: string;
  name: string;
  shared: string | undefined;
  /** File id of a newer version of this same view later in the conversation. */
  updatedBy?: string | undefined;
}) {
  const answers = useContext(LiveAnswersContext);
  const [spec, setSpec] = useState<MapViewSpec>();
  const [problem, setProblem] = useState<string>();
  const [activeDay, setActiveDay] = useState<string>("all");
  const [activeTag, setActiveTag] = useState<string>("all");
  const [view, setView] = useState<"map" | "list">("map");
  const [sheetView, setSheetView] = useState<"map" | "list">("map");
  const [expanded, setExpanded] = useState(false);
  const [detailId, setDetailId] = useState<string>();
  const [showOlder, setShowOlder] = useState(false);
  const [selectedId, setSelectedId] = useState<string>();
  const [focusTrigger, setFocusTrigger] = useState(0);
  const [centerTarget, setCenterTarget] = useState<CenterTarget>();
  const [picked, setPicked] = useState<Array<string>>([]);
  const [wasSent, setWasSent] = useState(false);
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const sheetCardRefs = useRef(new Map<string, HTMLElement>());
  const syncTimers = useRef<{
    inline?: ReturnType<typeof setTimeout>;
    sheet?: ReturnType<typeof setTimeout>;
  }>({});
  const seqRef = useRef(0);

  const centerOnLocation = useCallback((coords: UserLocation) => {
    seqRef.current += 1;
    setCenterTarget({ lat: coords.lat, lng: coords.lng, seq: seqRef.current });
  }, []);

  const userLoc = useUserLocation(centerOnLocation);

  useEffect(() => {
    const timers = syncTimers.current;
    return () => {
      if (timers.inline !== undefined) {
        clearTimeout(timers.inline);
      }
      if (timers.sheet !== undefined) {
        clearTimeout(timers.sheet);
      }
    };
  }, []);

  useEffect(() => {
    const request = new AbortController();
    fetchForOwner(fileUrl(id, shared), { signal: request.signal })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`Could not load map (${response.status})`);
        }
        const json: unknown = await response.json();
        const parsed = parseMapView(json);
        if ("error" in parsed) {
          throw new Error(parsed.error);
        }
        if (!request.signal.aborted) {
          setSpec(parsed.spec);
          setSelectedId(parsed.spec.places[0]?.id);
        }
      })
      .catch((error: unknown) => {
        if (!request.signal.aborted) {
          setProblem(error instanceof Error ? error.message : "Could not load map");
        }
      });
    return () => {
      request.abort();
    };
  }, [id, shared]);

  useEffect(() => {
    if (answers === undefined) {
      return undefined;
    }
    const leave = answers.join(id, (told) => {
      if (told.kind === "restore") {
        setPicked(restoredPicked(told.state));
        setWasSent(false);
      } else if (told.kind === "sent") {
        setPicked([]);
        setWasSent(true);
      }
    });
    answers.loaded(id);
    return leave;
  }, [answers, id]);

  const sheetOpen = expanded || detailId !== undefined;

  useEffect(() => {
    if (!sheetOpen) {
      return undefined;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      if (detailId !== undefined && expanded) {
        setDetailId(undefined);
      } else {
        setDetailId(undefined);
        setExpanded(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sheetOpen, detailId, expanded]);

  const togglePick = useCallback(
    (placeId: string) => {
      if (spec === undefined) {
        return;
      }
      setWasSent(false);
      setPicked((now) => {
        const next = now.includes(placeId)
          ? now.filter((one) => one !== placeId)
          : [...now, placeId];
        const text = mapAnswerText(spec, next);
        answers?.offer(id, text === "" ? undefined : { text, state: { picked: next } });
        return next;
      });
    },
    [answers, id, spec],
  );

  const clearPicked = useCallback(() => {
    setPicked([]);
    answers?.offer(id, undefined);
  }, [answers, id]);

  const dayIndex = useMemo(() => {
    const map = new Map<string, number>();
    spec?.days?.forEach((day, index) => {
      map.set(day.id, index);
    });
    return map;
  }, [spec]);

  const tags = useMemo(() => {
    if (spec === undefined) {
      return [];
    }
    const counts = new Map<string, number>();
    for (const place of spec.places) {
      if (activeDay !== "all" && place.day !== activeDay) {
        continue;
      }
      for (const tag of place.tags ?? []) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts.entries()].map(([label, count]) => ({ label, count }));
  }, [spec, activeDay]);

  const visiblePlaces = useMemo(() => {
    if (spec === undefined) {
      return [];
    }
    const filtered = spec.places.filter((place) => {
      if (activeDay !== "all" && place.day !== activeDay) {
        return false;
      }
      if (activeTag !== "all" && !(place.tags ?? []).includes(activeTag)) {
        return false;
      }
      return true;
    });
    if (spec.mode === "itinerary") {
      return [...filtered].sort((a, b) => {
        const dayDiff =
          (a.day === undefined ? 999 : (dayIndex.get(a.day) ?? 999)) -
          (b.day === undefined ? 999 : (dayIndex.get(b.day) ?? 999));
        if (dayDiff !== 0) {
          return dayDiff;
        }
        return (a.order ?? 0) - (b.order ?? 0);
      });
    }
    return filtered;
  }, [spec, activeDay, activeTag, dayIndex]);

  const effectiveSelectedId =
    selectedId !== undefined && visiblePlaces.some((place) => place.id === selectedId)
      ? selectedId
      : visiblePlaces[0]?.id;

  const byDayColor = spec?.mode === "itinerary" && (spec.days?.length ?? 0) > 1;
  const pins = useMemo(() => {
    const perDay = new Map<string, number>();
    return visiblePlaces.map((place, index) => {
      const key = place.day ?? "_";
      const next = (perDay.get(key) ?? 0) + 1;
      perDay.set(key, next);
      const number = spec?.mode === "itinerary" ? next : index + 1;
      return { place, number, color: pinColor(place, dayIndex, byDayColor) };
    });
  }, [visiblePlaces, spec?.mode, dayIndex, byDayColor]);

  const routes = useMemo(() => {
    if (spec === undefined || !spec.route || pins.length < 2) {
      return [];
    }
    if (spec.mode === "itinerary" && (spec.days?.length ?? 0) > 0) {
      const groups = new Map<
        string,
        { color: string; points: Array<{ lat: number; lng: number }> }
      >();
      for (const pin of pins) {
        const key = pin.place.day ?? "route";
        const group = groups.get(key) ?? { color: pin.color, points: [] };
        group.points.push({ lat: pin.place.lat, lng: pin.place.lng });
        groups.set(key, group);
      }
      return [...groups.entries()].flatMap(([key, group]) =>
        group.points.length >= 2 ? [{ key, ...group }] : [],
      );
    }
    return [
      {
        key: "all",
        color: pins[0]?.color ?? "oklch(48.2% 0.075 231.5)",
        points: pins.map(({ place }) => ({ lat: place.lat, lng: place.lng })),
      },
    ];
  }, [spec, pins]);

  const pickedSet = useMemo(() => new Set(picked), [picked]);

  const liveDistanceFor = useCallback(
    (place: Pick<MapPlace, "lat" | "lng">): string | undefined => {
      if (userLoc.location === undefined) {
        return undefined;
      }
      const label = formatDistance(distanceMeters(userLoc.location, place));
      return label === "" ? undefined : `${label} away`;
    },
    [userLoc.location],
  );

  const selectFromPin = useCallback((placeId: string, inSheet: boolean) => {
    setSelectedId(placeId);
    const refs = inSheet ? sheetCardRefs.current : cardRefs.current;
    refs.get(placeId)?.scrollIntoView({
      behavior: "smooth",
      inline: "center",
      block: "nearest",
    });
  }, []);

  const focusPlace = useCallback((placeId: string) => {
    seqRef.current += 1;
    setSelectedId(placeId);
    setFocusTrigger(seqRef.current);
  }, []);

  const openDetail = useCallback(
    (placeId: string) => {
      focusPlace(placeId);
      setDetailId(placeId);
    },
    [focusPlace],
  );

  const openSheet = useCallback((initialView: "map" | "list" = "map") => {
    setSheetView(initialView);
    setExpanded(true);
  }, []);

  const closeSheet = useCallback(() => {
    setDetailId(undefined);
    setExpanded(false);
  }, []);

  const backToMap = useCallback(() => {
    setDetailId(undefined);
    setSheetView("map");
    setExpanded(true);
  }, []);

  const onCarouselScroll = useCallback((container: HTMLDivElement, inSheet: boolean) => {
    const key = inSheet ? "sheet" : "inline";
    const existing = syncTimers.current[key];
    if (existing !== undefined) {
      clearTimeout(existing);
    }
    syncTimers.current[key] = setTimeout(() => {
      const refs = inSheet ? sheetCardRefs.current : cardRefs.current;
      const boxRect = container.getBoundingClientRect();
      const center = boxRect.left + boxRect.width / 2;
      let closestId: string | undefined;
      let best = Number.POSITIVE_INFINITY;
      for (const [placeId, card] of refs) {
        const rect = card.getBoundingClientRect();
        const dist = Math.abs(rect.left + rect.width / 2 - center);
        if (dist < best) {
          best = dist;
          closestId = placeId;
        }
      }
      if (closestId !== undefined) {
        setSelectedId((now) => (now === closestId ? now : closestId));
      }
    }, CAROUSEL_SYNC_MS);
  }, []);

  if (problem !== undefined) {
    return (
      <section id={`view-${id}`} className="map-view map-view-empty" aria-label={name}>
        <p className="quiet">{problem}</p>
      </section>
    );
  }
  if (spec === undefined) {
    return (
      <section id={`view-${id}`} className="map-view map-view-loading" aria-label={name}>
        <div className="map-skeleton" />
      </section>
    );
  }

  const jumpToLatest = () => {
    if (updatedBy === undefined) {
      return;
    }
    document.getElementById(`view-${updatedBy}`)?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  };

  if (updatedBy !== undefined && !showOlder) {
    return (
      <section id={`view-${id}`} className="map-view map-view-superseded" aria-label={spec.title}>
        <div className="map-superseded-info">
          <strong>{spec.title}</strong>
          <span className="quiet">Updated below</span>
        </div>
        <div className="map-superseded-acts">
          <button type="button" className="map-expand-btn" onClick={jumpToLatest}>
            Latest
          </button>
          <button type="button" className="map-clear-btn" onClick={() => setShowOlder(true)}>
            Show
          </button>
        </div>
      </section>
    );
  }

  const activeDayObj = spec.days?.find((day) => day.id === activeDay);
  const hasFilters = (spec.days !== undefined && spec.days.length > 0) || tags.length > 0;
  const fitKey = `${activeDay}:${activeTag}:${sheetOpen ? "fs" : "in"}`;
  const canPick = answers !== undefined;
  const pickVerb = spec.pickPrompt ?? "Pick";
  const listLabel = spec.mode === "itinerary" ? "Plan" : "List";

  const detailIndex =
    detailId === undefined ? -1 : pins.findIndex(({ place }) => place.id === detailId);
  const detailItem = detailIndex >= 0 ? pins[detailIndex] : undefined;

  const renderFilters = () => (
    <>
      {spec.days !== undefined && spec.days.length > 0 && (
        <div className="map-pills" role="tablist" aria-label="Days">
          <button
            type="button"
            role="tab"
            className="map-pill"
            aria-selected={activeDay === "all"}
            onClick={() => {
              setActiveDay("all");
              setActiveTag("all");
            }}
          >
            All ({spec.places.length})
          </button>
          {spec.days.map((day, index) => {
            const count = spec.places.filter((place) => place.day === day.id).length;
            const color = pinColor(
              { id: "", name: "", lat: 0, lng: 0, category: "other", day: day.id },
              dayIndex,
              spec.days !== undefined && spec.days.length > 1,
            );
            return (
              <button
                key={day.id}
                type="button"
                role="tab"
                className="map-pill"
                aria-selected={activeDay === day.id}
                onClick={() => {
                  setActiveDay(day.id);
                  setActiveTag("all");
                }}
              >
                {spec.days !== undefined && spec.days.length > 1 && (
                  <span className="map-pill-dot" style={{ background: color }} aria-hidden="true" />
                )}
                <span>{day.label}</span>
                <span className="map-pill-count">{count}</span>
                <span className="sr-only">Day {index + 1}</span>
              </button>
            );
          })}
        </div>
      )}
      {activeDayObj?.summary !== undefined && (
        <p className="map-day-summary quiet">{activeDayObj.summary}</p>
      )}
      {tags.length > 0 && (
        <div className="map-pills" role="group" aria-label="Filter places">
          <button
            type="button"
            className="map-pill"
            aria-pressed={activeTag === "all"}
            onClick={() => setActiveTag("all")}
          >
            All (
            {activeDay === "all"
              ? spec.places.length
              : spec.places.filter((p) => p.day === activeDay).length}
            )
          </button>
          {tags.map(({ label, count }) => (
            <button
              key={label}
              type="button"
              className="map-pill"
              aria-pressed={activeTag === label}
              onClick={() => setActiveTag((now) => (now === label ? "all" : label))}
            >
              {label} <span className="map-pill-count">{count}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );

  const renderCard = (
    item: (typeof pins)[number],
    inSheet: boolean,
    variant: "inline" | "compact" | "timeline",
  ) => {
    const { place, number, color } = item;
    const isSelected = place.id === effectiveSelectedId;
    const isPicked = pickedSet.has(place.id);
    const liveDist = liveDistanceFor(place);
    const meta = [place.area, liveDist ?? place.distance, place.hours].filter(Boolean).join(" · ");
    const compactMeta = [liveDist ?? place.distance, place.area].filter(Boolean).join(" · ");
    const slot = [place.time, place.duration].filter(Boolean).join(" · ");
    const subParts = [slot, place.rating, CATEGORY_LABELS[place.category], place.price].filter(
      Boolean,
    );
    const firstPhoto = place.photos?.[0];
    const photoCount = place.photos?.length ?? 0;

    if (variant === "compact" || variant === "inline") {
      return (
        <article
          key={place.id}
          ref={(node) => {
            const refs = inSheet ? sheetCardRefs.current : cardRefs.current;
            if (node === null) {
              refs.delete(place.id);
            } else {
              refs.set(place.id, node);
            }
          }}
          className={
            variant === "compact"
              ? "place-card place-card-compact place-card-sheet"
              : "place-card place-card-compact"
          }
          data-selected={isSelected ? "" : undefined}
          data-picked={isPicked ? "" : undefined}
          onClick={(event) => {
            if (isInside(event.target, "a, button")) {
              return;
            }
            openDetail(place.id);
          }}
        >
          {firstPhoto !== undefined && (
            <div className="place-thumb" data-pictures="">
              <button
                type="button"
                className="place-photo-btn place-thumb-btn"
                aria-haspopup="dialog"
                aria-label={`View photo of ${place.name}`}
                onClick={openPicture}
              >
                <VisibleImage
                  src={fileUrl(firstPhoto.fileId, shared)}
                  alt={firstPhoto.caption ?? place.name}
                  loading="lazy"
                />
              </button>
              <span className="place-num place-thumb-num" style={{ background: color }}>
                {number}
              </span>
              {photoCount > 1 && <span className="place-thumb-count">1/{photoCount}</span>}
            </div>
          )}
          <div className="place-compact-body">
            <div className="place-top">
              {firstPhoto === undefined && (
                <span className="place-num" style={{ background: color }}>
                  {number}
                </span>
              )}
              <div className="place-titles">
                <h3 className="place-name">{place.name}</h3>
                {subParts.length > 0 && (
                  <p className="place-sub place-sub-line">{subParts.join(" · ")}</p>
                )}
              </div>
              {place.booked ? (
                <span className="place-booked">Booked</span>
              ) : (
                <button
                  type="button"
                  className="place-open-btn"
                  aria-label={`Details for ${place.name}`}
                  onClick={() => openDetail(place.id)}
                >
                  ›
                </button>
              )}
            </div>
            {compactMeta !== "" && <p className="place-meta quiet">{compactMeta}</p>}
            {place.status !== undefined && (
              <p className="place-status" data-tone={place.statusTone ?? "neutral"}>
                {place.status}
              </p>
            )}
            <div className="place-actions">
              {canPick && (
                <button
                  type="button"
                  className="place-act place-act-pick"
                  aria-pressed={isPicked}
                  onClick={() => togglePick(place.id)}
                >
                  {isPicked ? "✓ Picked" : pickVerb}
                </button>
              )}
              <a
                className="place-act"
                href={googleMapsHref(place)}
                target="_blank"
                rel="noreferrer"
                aria-label={`Open ${place.name} in Google Maps`}
              >
                Maps
              </a>
            </div>
          </div>
        </article>
      );
    }

    return (
      <article
        key={place.id}
        ref={(node) => {
          const refs = inSheet ? sheetCardRefs.current : cardRefs.current;
          if (node === null) {
            refs.delete(place.id);
          } else {
            refs.set(place.id, node);
          }
        }}
        className="place-card place-card-row"
        data-selected={isSelected ? "" : undefined}
        data-picked={isPicked ? "" : undefined}
        onClick={(event) => {
          if (isInside(event.target, "a, button")) {
            return;
          }
          openDetail(place.id);
        }}
      >
        {firstPhoto !== undefined && (
          <div className="place-row-thumb" data-pictures="">
            <button
              type="button"
              className="place-photo-btn place-thumb-btn"
              aria-haspopup="dialog"
              aria-label={`View photo of ${place.name}`}
              onClick={openPicture}
            >
              <VisibleImage
                src={fileUrl(firstPhoto.fileId, shared)}
                alt={firstPhoto.caption ?? place.name}
                loading="lazy"
              />
            </button>
            <span className="place-num place-thumb-num" style={{ background: color }}>
              {number}
            </span>
            {photoCount > 1 && <span className="place-thumb-count">1/{photoCount}</span>}
          </div>
        )}
        <div className="place-body">
          <div className="place-top">
            {firstPhoto === undefined && (
              <span className="place-num" style={{ background: color }}>
                {number}
              </span>
            )}
            <div className="place-titles">
              <h3 className="place-name">{place.name}</h3>
              {subParts.length > 0 && (
                <p className="place-sub place-sub-line">{subParts.join(" · ")}</p>
              )}
            </div>
            {place.booked ? (
              <span className="place-booked">Booked</span>
            ) : (
              <button
                type="button"
                className="place-open-btn"
                aria-label={`Details for ${place.name}`}
                onClick={() => openDetail(place.id)}
              >
                ›
              </button>
            )}
          </div>

          {meta !== "" && <p className="place-meta quiet">{meta}</p>}
          {place.status !== undefined && (
            <p className="place-status" data-tone={place.statusTone ?? "neutral"}>
              {place.status}
            </p>
          )}
          {place.note !== undefined && <p className="place-note place-note-clamp">{place.note}</p>}

          <div className="place-actions">
            {canPick && (
              <button
                type="button"
                className="place-act place-act-pick"
                aria-pressed={isPicked}
                onClick={() => togglePick(place.id)}
              >
                {isPicked ? "✓ Picked" : pickVerb}
              </button>
            )}
            <a
              className="place-act"
              href={googleMapsHref(place)}
              target="_blank"
              rel="noreferrer"
              aria-label={`Open ${place.name} in Google Maps`}
            >
              Maps
            </a>
            {place.bookingUrl !== undefined && (
              <a className="place-act" href={place.bookingUrl} target="_blank" rel="noreferrer">
                Book
              </a>
            )}
            {place.url !== undefined && place.url !== place.bookingUrl && (
              <a className="place-act" href={place.url} target="_blank" rel="noreferrer">
                Site
              </a>
            )}
            {place.phone !== undefined && (
              <a className="place-act" href={`tel:${place.phone.replaceAll(/\s+/g, "")}`}>
                Call
              </a>
            )}
            <button
              type="button"
              className="place-act"
              onClick={() => {
                focusPlace(place.id);
                if (inSheet) {
                  setSheetView("map");
                } else {
                  setView("map");
                }
              }}
            >
              On map
            </button>
          </div>
        </div>
      </article>
    );
  };

  const renderTimeline = (inSheet: boolean) => {
    const groups: Array<{
      dayLabel?: string;
      summary?: string;
      items: Array<(typeof pins)[number]>;
    }> = [];
    if (spec.mode === "itinerary" && spec.days !== undefined && spec.days.length > 0) {
      const byDay = new Map<string, Array<(typeof pins)[number]>>();
      for (const pin of pins) {
        const key = pin.place.day ?? "_";
        const list = byDay.get(key) ?? [];
        list.push(pin);
        byDay.set(key, list);
      }
      for (const day of spec.days) {
        const items = byDay.get(day.id);
        if (items !== undefined && items.length > 0) {
          groups.push({ dayLabel: day.label, summary: day.summary, items });
        }
      }
      const ungrouped = byDay.get("_");
      if (ungrouped !== undefined && ungrouped.length > 0) {
        groups.push({ items: ungrouped });
      }
    } else {
      groups.push({ items: pins });
    }

    return (
      <div className="place-list">
        {groups.map((group, gIndex) => (
          <div key={group.dayLabel ?? gIndex} className="place-group">
            {group.dayLabel !== undefined && activeDay === "all" && (
              <div className="place-group-head">
                <strong>{group.dayLabel}</strong>
                {group.summary !== undefined && <span className="quiet">{group.summary}</span>}
              </div>
            )}
            {group.items.map((item) => (
              <div key={item.place.id} className="timeline-stop">
                {item.place.travel !== undefined && (
                  <div className="timeline-travel quiet">↓ {item.place.travel}</div>
                )}
                {renderCard(item, inSheet, "timeline")}
              </div>
            ))}
          </div>
        ))}
      </div>
    );
  };

  const renderDetail = (item: (typeof pins)[number]) => {
    const { place, number, color } = item;
    const isPicked = pickedSet.has(place.id);
    const liveDist = liveDistanceFor(place);
    const dayObj =
      place.day === undefined ? undefined : spec.days?.find((day) => day.id === place.day);
    const slot = [dayObj?.label ?? place.day, place.time, place.duration]
      .filter(Boolean)
      .join(" · ");
    const prevPin = detailIndex > 0 ? pins[detailIndex - 1] : undefined;
    const nextPin =
      detailIndex >= 0 && detailIndex < pins.length - 1 ? pins[detailIndex + 1] : undefined;

    return (
      <aside className="place-detail" aria-label={place.name}>
        <header className="place-detail-bar">
          <button type="button" className="map-expand-btn" onClick={backToMap}>
            ← Map
          </button>
          <div className="place-detail-nav">
            {pins.length > 1 && (
              <>
                <button
                  type="button"
                  className="map-close-btn"
                  aria-label="Previous place"
                  disabled={prevPin === undefined}
                  onClick={() => prevPin !== undefined && openDetail(prevPin.place.id)}
                >
                  ‹
                </button>
                <span className="quiet place-detail-count">
                  {detailIndex + 1} / {pins.length}
                </span>
                <button
                  type="button"
                  className="map-close-btn"
                  aria-label="Next place"
                  disabled={nextPin === undefined}
                  onClick={() => nextPin !== undefined && openDetail(nextPin.place.id)}
                >
                  ›
                </button>
              </>
            )}
            <button
              type="button"
              className="map-close-btn"
              aria-label="Close place details"
              onClick={closeSheet}
            >
              ×
            </button>
          </div>
        </header>

        <div className="place-detail-scroll">
          {place.photos !== undefined && place.photos.length > 0 && (
            <div className="place-detail-gallery" data-pictures="">
              {place.photos.map((photo, index) => (
                <figure key={photo.fileId} className="place-detail-figure">
                  <button
                    type="button"
                    className="place-detail-photo"
                    aria-haspopup="dialog"
                    onClick={openPicture}
                  >
                    <VisibleImage
                      src={fileUrl(photo.fileId, shared)}
                      alt={photo.caption ?? `${place.name} photo ${index + 1}`}
                    />
                    {place.photos !== undefined && place.photos.length > 1 && (
                      <span className="place-detail-photo-count">
                        {index + 1} / {place.photos.length}
                      </span>
                    )}
                  </button>
                  {photo.caption !== undefined && (
                    <figcaption className="quiet">{photo.caption}</figcaption>
                  )}
                </figure>
              ))}
            </div>
          )}

          <div className="place-detail-content">
            <div className="place-detail-head">
              <span className="place-num" style={{ background: color }}>
                {number}
              </span>
              <div className="place-detail-titles">
                <h2>{place.name}</h2>
                <div className="place-sub">
                  <span>{CATEGORY_LABELS[place.category]}</span>
                  {place.price !== undefined && <span>{place.price}</span>}
                  {place.rating !== undefined && <span>{place.rating}</span>}
                  {place.area !== undefined && <span>{place.area}</span>}
                </div>
              </div>
              {place.booked && <span className="place-booked">Booked</span>}
            </div>

            {slot !== "" && <p className="place-detail-slot">{slot}</p>}
            {place.status !== undefined && (
              <p className="place-detail-status" data-tone={place.statusTone ?? "neutral"}>
                {place.status}
              </p>
            )}
            {place.note !== undefined && <p className="place-detail-note">{place.note}</p>}

            <dl className="place-detail-facts">
              {(liveDist !== undefined || place.distance !== undefined) && (
                <div>
                  <dt>Distance</dt>
                  <dd>
                    {[liveDist, place.distance].filter(Boolean).join(" · ")}
                    {spec.anchor !== undefined &&
                    place.distance !== undefined &&
                    liveDist === undefined
                      ? ` from ${spec.anchor.name}`
                      : ""}
                  </dd>
                </div>
              )}
              {place.address !== undefined && (
                <div>
                  <dt>Address</dt>
                  <dd>
                    <a href={googleMapsHref(place)} target="_blank" rel="noreferrer">
                      {place.address}
                    </a>
                  </dd>
                </div>
              )}
              {place.hours !== undefined && (
                <div>
                  <dt>Hours</dt>
                  <dd>{place.hours}</dd>
                </div>
              )}
              {place.travel !== undefined && (
                <div>
                  <dt>Getting there</dt>
                  <dd>{place.travel}</dd>
                </div>
              )}
              {place.phone !== undefined && (
                <div>
                  <dt>Phone</dt>
                  <dd>
                    <a href={`tel:${place.phone.replaceAll(/\s+/g, "")}`}>{place.phone}</a>
                  </dd>
                </div>
              )}
              {place.url !== undefined && (
                <div>
                  <dt>Website</dt>
                  <dd>
                    <a href={place.url} target="_blank" rel="noreferrer">
                      {hostOf(place.url)}
                    </a>
                  </dd>
                </div>
              )}
            </dl>

            {place.tags !== undefined && place.tags.length > 0 && (
              <div className="place-detail-tags">
                {place.tags.map((tag) => (
                  <span key={tag} className="place-tag">
                    {tag}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        <footer className="place-detail-foot">
          {canPick && (
            <button
              type="button"
              className="place-act place-act-pick place-detail-primary"
              aria-pressed={isPicked}
              onClick={() => togglePick(place.id)}
            >
              {isPicked ? "✓ Picked" : pickVerb}
            </button>
          )}
          <a
            className="place-act"
            href={googleMapsHref(place)}
            target="_blank"
            rel="noreferrer"
            aria-label={`Open ${place.name} in Google Maps`}
          >
            Google Maps
          </a>
          {place.bookingUrl !== undefined && (
            <a className="place-act" href={place.bookingUrl} target="_blank" rel="noreferrer">
              Book
            </a>
          )}
          {place.phone !== undefined && (
            <a className="place-act" href={`tel:${place.phone.replaceAll(/\s+/g, "")}`}>
              Call
            </a>
          )}
        </footer>
      </aside>
    );
  };

  const pickedNames = picked
    .map((pid) => spec.places.find((place) => place.id === pid)?.name)
    .filter((one): one is string => one !== undefined);

  const renderInlineBody = () => (
    <>
      {renderFilters()}
      {view === "map" ? (
        <>
          <SlippyMap
            pins={pins}
            anchor={spec.anchor}
            userLocation={userLoc.location}
            locating={userLoc.locating}
            locationNote={userLoc.note}
            selectedId={effectiveSelectedId}
            pickedIds={pickedSet}
            routes={routes}
            fitKey={fitKey}
            focusTrigger={focusTrigger}
            centerTarget={centerTarget}
            interactivePan={false}
            expanded={false}
            hasFilters={hasFilters}
            onSelect={(placeId) => selectFromPin(placeId, false)}
            onOpenDetail={openDetail}
            onExpand={() => openSheet("map")}
            onLocate={userLoc.locate}
          />
          <div
            className="place-carousel"
            role="region"
            aria-label="Places"
            onScroll={(event) => onCarouselScroll(event.currentTarget, false)}
          >
            {pins.map((item) => renderCard(item, false, "inline"))}
          </div>
        </>
      ) : (
        renderTimeline(false)
      )}
    </>
  );

  return (
    <>
      <section id={`view-${id}`} className="map-view" aria-label={spec.title}>
        {updatedBy !== undefined && (
          <div className="map-older-banner">
            <span className="quiet">Older version · Updated below</span>
            <div className="map-superseded-acts">
              <button type="button" className="map-clear-btn" onClick={jumpToLatest}>
                Jump to latest
              </button>
              <button type="button" className="map-clear-btn" onClick={() => setShowOlder(false)}>
                Collapse
              </button>
            </div>
          </div>
        )}
        <header className="map-head">
          <div className="map-head-text">
            <h2>{spec.title}</h2>
            <p className="quiet">
              {spec.subtitle ??
                `${spec.places.length} ${spec.places.length === 1 ? "place" : "places"}${spec.anchor ? ` · near ${spec.anchor.name}` : ""}`}
            </p>
          </div>
          <div className="map-head-acts">
            <button
              type="button"
              className="map-mode-btn"
              onClick={() => setView(view === "map" ? "list" : "map")}
            >
              {view === "map" ? listLabel : "Map"}
            </button>
            <button
              type="button"
              className="map-expand-btn"
              aria-label="Open full-screen map"
              onClick={() => openSheet(view)}
            >
              Full
            </button>
          </div>
        </header>

        {renderInlineBody()}

        {picked.length > 0 && (
          <footer className="map-picked-bar">
            <span>
              <strong>{picked.length} picked:</strong> {pickedNames.join(", ")}
            </span>
            <button type="button" className="map-clear-btn" onClick={clearPicked}>
              Clear
            </button>
          </footer>
        )}
        {wasSent && picked.length === 0 && (
          <p className="map-sent quiet">Sent your selection to the agent.</p>
        )}
      </section>

      {sheetOpen &&
        createPortal(
          <div
            className="map-sheet"
            data-view={sheetView}
            data-detail={detailItem !== undefined ? "" : undefined}
            data-picked={picked.length > 0 ? "" : undefined}
            role="dialog"
            aria-modal="true"
            aria-label={detailItem?.place.name ?? spec.title}
          >
            <div className="map-sheet-stage">
              {sheetView === "map" ? (
                <>
                  <div className="map-sheet-canvas">
                    <SlippyMap
                      pins={pins}
                      anchor={spec.anchor}
                      userLocation={userLoc.location}
                      locating={userLoc.locating}
                      locationNote={userLoc.note}
                      selectedId={effectiveSelectedId}
                      pickedIds={pickedSet}
                      routes={routes}
                      fitKey={fitKey}
                      focusTrigger={focusTrigger}
                      centerTarget={centerTarget}
                      interactivePan={true}
                      expanded={true}
                      hasFilters={hasFilters}
                      hasPicked={picked.length > 0}
                      onSelect={(placeId) => {
                        selectFromPin(placeId, true);
                        if (detailItem !== undefined) {
                          setDetailId(placeId);
                        }
                      }}
                      onOpenDetail={openDetail}
                      onLocate={userLoc.locate}
                    />
                  </div>
                  <header className="map-sheet-float-top">
                    <div className="map-sheet-bar-float">
                      <h2 className="map-sheet-title">{spec.title}</h2>
                      <div className="map-head-acts">
                        <button
                          type="button"
                          className="map-mode-btn"
                          onClick={() => setSheetView("list")}
                        >
                          {listLabel}
                        </button>
                        <button
                          type="button"
                          className="map-close-btn"
                          aria-label="Close full-screen map"
                          onClick={closeSheet}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                    {renderFilters()}
                  </header>
                  <div className="map-sheet-float-bottom">
                    <div
                      className="place-carousel place-carousel-sheet"
                      role="region"
                      aria-label="Places"
                      onScroll={(event) => onCarouselScroll(event.currentTarget, true)}
                    >
                      {pins.map((item) => renderCard(item, true, "compact"))}
                    </div>
                    {picked.length > 0 && (
                      <footer className="map-sheet-foot">
                        <span className="map-sheet-picked">
                          <strong>{picked.length} picked:</strong> {pickedNames.join(", ")}
                        </span>
                        <div className="map-sheet-foot-acts">
                          <button type="button" className="map-clear-btn" onClick={clearPicked}>
                            Clear
                          </button>
                          <button type="button" className="map-done-btn" onClick={closeSheet}>
                            Done
                          </button>
                        </div>
                      </footer>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <header className="map-sheet-bar">
                    <div className="map-head-text">
                      <h2>{spec.title}</h2>
                      {spec.subtitle !== undefined && <p className="quiet">{spec.subtitle}</p>}
                    </div>
                    <div className="map-head-acts">
                      <button
                        type="button"
                        className="map-mode-btn"
                        onClick={() => setSheetView("map")}
                      >
                        Map
                      </button>
                      <button
                        type="button"
                        className="map-close-btn"
                        aria-label="Close full-screen map"
                        onClick={closeSheet}
                      >
                        ×
                      </button>
                    </div>
                  </header>
                  <div className="map-sheet-body" data-view={sheetView}>
                    {renderFilters()}
                    {renderTimeline(true)}
                  </div>
                  {picked.length > 0 && (
                    <footer className="map-sheet-foot">
                      <span className="map-sheet-picked">
                        <strong>{picked.length} picked:</strong> {pickedNames.join(", ")}
                      </span>
                      <div className="map-sheet-foot-acts">
                        <button type="button" className="map-clear-btn" onClick={clearPicked}>
                          Clear
                        </button>
                        <button type="button" className="map-done-btn" onClick={closeSheet}>
                          Done
                        </button>
                      </div>
                    </footer>
                  )}
                </>
              )}
            </div>

            {detailItem !== undefined && renderDetail(detailItem)}
          </div>,
          document.body,
        )}
    </>
  );
}

export const MapView = memo(MapScreen);
