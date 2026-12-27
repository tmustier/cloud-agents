import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { googleMapsHref, mapAnswerText, parseMapView } from "../src/map-view.ts";
import type { MapCategory, MapViewSpec } from "../src/map-view.ts";
import { fileUrl } from "./api.ts";
import { LiveAnswersContext } from "./live-page.tsx";
import { open as openPicture } from "./pictures.tsx";
import { pinColor, SlippyMap } from "./slippy-map.tsx";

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

function isElement(value: EventTarget | null): value is Element {
  return value !== null && "closest" in value && typeof value.closest === "function";
}

function isInside(target: EventTarget | null, selector: string): boolean {
  return isElement(target) && target.closest(selector) !== null;
}

function restoredPicked(state: unknown): Array<string> {
  if (typeof state !== "object" || state === null || !("picked" in state)) {
    return [];
  }
  const raw = state.picked;
  return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
}

/** A native interactive map, places explorer, or day-by-day itinerary rendered in the conversation. */
export function MapView({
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
  const [expanded, setExpanded] = useState(false);
  const [showOlder, setShowOlder] = useState(false);
  const [selectedId, setSelectedId] = useState<string>();
  const [focusTrigger, setFocusTrigger] = useState(0);
  const [picked, setPicked] = useState<Array<string>>([]);
  const [wasSent, setWasSent] = useState(false);
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const sheetCardRefs = useRef(new Map<string, HTMLElement>());

  useEffect(() => {
    let cancelled = false;
    fetch(fileUrl(id, shared))
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`Could not load map (${response.status})`);
        }
        const json: unknown = await response.json();
        const parsed = parseMapView(json);
        if ("error" in parsed) {
          throw new Error(parsed.error);
        }
        if (!cancelled) {
          setSpec(parsed.spec);
          setSelectedId(parsed.spec.places[0]?.id);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setProblem(error instanceof Error ? error.message : "Could not load map");
        }
      });
    return () => {
      cancelled = true;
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

  useEffect(() => {
    if (!expanded) {
      return undefined;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setExpanded(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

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

  const selectFromPin = useCallback((placeId: string, inSheet: boolean) => {
    setSelectedId(placeId);
    const refs = inSheet ? sheetCardRefs.current : cardRefs.current;
    refs.get(placeId)?.scrollIntoView({
      behavior: "smooth",
      inline: "center",
      block: "nearest",
    });
  }, []);

  const selectFromCard = useCallback((placeId: string) => {
    setSelectedId(placeId);
    setFocusTrigger((n) => n + 1);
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
  const fitKey = `${activeDay}:${activeTag}:${expanded ? "fs" : "in"}`;
  const canPick = answers !== undefined;
  const pickVerb = spec.pickPrompt ?? "Pick";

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

  const renderCard = (item: (typeof pins)[number], inSheet: boolean, isTimeline: boolean) => {
    const { place, number, color } = item;
    const isSelected = place.id === effectiveSelectedId;
    const isPicked = pickedSet.has(place.id);
    const meta = [place.area, place.distance, place.hours].filter(Boolean).join(" · ");
    const slot = [place.time, place.duration].filter(Boolean).join(" · ");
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
        className={isTimeline ? "place-card place-card-row" : "place-card"}
        data-selected={isSelected ? "" : undefined}
        data-picked={isPicked ? "" : undefined}
        onClick={(event) => {
          if (isInside(event.target, "a, button")) {
            return;
          }
          selectFromCard(place.id);
        }}
      >
        {place.photos !== undefined && place.photos.length > 0 && (
          <div className="place-photos" data-pictures="">
            {place.photos.map((photo, index) => (
              <button
                key={photo.fileId}
                type="button"
                className="place-photo-btn"
                aria-haspopup="dialog"
                onClick={openPicture}
              >
                <img
                  src={fileUrl(photo.fileId, shared)}
                  alt={photo.caption ?? `${place.name} photo ${index + 1}`}
                  loading="lazy"
                />
              </button>
            ))}
          </div>
        )}
        <div className="place-body">
          <div className="place-top">
            <span className="place-num" style={{ background: color }}>
              {number}
            </span>
            <div className="place-titles">
              <h3 className="place-name">{place.name}</h3>
              <div className="place-sub">
                {slot !== "" && <span className="place-slot">{slot}</span>}
                <span>{CATEGORY_LABELS[place.category]}</span>
                {place.price !== undefined && <span>{place.price}</span>}
                {place.rating !== undefined && <span>{place.rating}</span>}
              </div>
            </div>
            {place.booked && <span className="place-booked">Booked</span>}
          </div>

          {meta !== "" && <p className="place-meta quiet">{meta}</p>}
          {place.status !== undefined && (
            <p className="place-status" data-tone={place.statusTone ?? "neutral"}>
              {place.status}
            </p>
          )}
          {place.note !== undefined && <p className="place-note">{place.note}</p>}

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
            {isTimeline && (
              <button
                type="button"
                className="place-act"
                onClick={() => {
                  selectFromCard(place.id);
                  setView("map");
                }}
              >
                On map
              </button>
            )}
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
                {renderCard(item, inSheet, true)}
              </div>
            ))}
          </div>
        ))}
      </div>
    );
  };

  const pickedNames = picked
    .map((pid) => spec.places.find((place) => place.id === pid)?.name)
    .filter((one): one is string => one !== undefined);

  const renderBody = (inSheet: boolean) => (
    <>
      {renderFilters()}
      {view === "map" ? (
        <>
          <SlippyMap
            pins={pins}
            anchor={spec.anchor}
            selectedId={effectiveSelectedId}
            pickedIds={pickedSet}
            routes={routes}
            fitKey={fitKey}
            focusTrigger={focusTrigger}
            interactivePan={inSheet}
            expanded={inSheet}
            onSelect={(placeId) => selectFromPin(placeId, inSheet)}
            onExpand={inSheet ? undefined : () => setExpanded(true)}
          />
          <div className="place-carousel" role="region" aria-label="Places">
            {pins.map((item) => renderCard(item, inSheet, false))}
          </div>
        </>
      ) : (
        renderTimeline(inSheet)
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
            <div className="map-seg" role="group" aria-label="View mode">
              <button type="button" aria-pressed={view === "map"} onClick={() => setView("map")}>
                Map
              </button>
              <button type="button" aria-pressed={view === "list"} onClick={() => setView("list")}>
                {spec.mode === "itinerary" ? "Plan" : "List"}
              </button>
            </div>
            <button
              type="button"
              className="map-expand-btn"
              aria-label="Open full-screen map"
              onClick={() => setExpanded(true)}
            >
              Full
            </button>
          </div>
        </header>

        {renderBody(false)}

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

      {expanded &&
        createPortal(
          <div className="map-sheet" role="dialog" aria-modal="true" aria-label={spec.title}>
            <header className="map-sheet-bar">
              <div className="map-head-text">
                <h2>{spec.title}</h2>
                {spec.subtitle !== undefined && <p className="quiet">{spec.subtitle}</p>}
              </div>
              <div className="map-head-acts">
                <div className="map-seg" role="group" aria-label="View mode">
                  <button
                    type="button"
                    aria-pressed={view === "map"}
                    onClick={() => setView("map")}
                  >
                    Map
                  </button>
                  <button
                    type="button"
                    aria-pressed={view === "list"}
                    onClick={() => setView("list")}
                  >
                    {spec.mode === "itinerary" ? "Plan" : "List"}
                  </button>
                </div>
                <button
                  type="button"
                  className="map-close-btn"
                  aria-label="Close full-screen map"
                  onClick={() => setExpanded(false)}
                >
                  ×
                </button>
              </div>
            </header>
            <div className="map-sheet-body" data-view={view}>
              {renderBody(true)}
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
                  <button type="button" className="map-done-btn" onClick={() => setExpanded(false)}>
                    Done
                  </button>
                </div>
              </footer>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
