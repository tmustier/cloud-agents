import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ComponentProps, MouseEvent, ReactNode, Ref } from "react";
import { answers } from "./answers.ts";
import { back, useAction, useAnswer, useNarrow } from "./hooks.ts";
import {
  AppearanceIcon,
  BackIcon,
  BellIcon,
  ConnectionsIcon,
  DetailsIcon,
  KeyIcon,
  MembersIcon,
  PlatformIcon,
  ProfilesIcon,
  SandboxIcon,
  ProjectsIcon,
  VoiceIcon,
} from "./icons.tsx";
import { InOrder, RowsCover } from "./in-order.tsx";
import { glideRow } from "./row-glide.ts";
import { placePath } from "./places.ts";
import { Notice } from "./notice.tsx";
import { RecordingSettings } from "./settings-recording.tsx";
import { Notifications } from "./notifications.tsx";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { isSettled } from "./question.ts";
import type { Answered } from "./question.ts";
import { AppearanceSettings } from "./settings-appearance.tsx";
import { Connections } from "./settings-connections.tsx";
import { YourDetails } from "./settings-details.tsx";
import { GITHUB, PlatformKeys, platformKeys } from "./settings-keys.tsx";
import { SandboxSettings } from "./sandbox-picker.tsx";
import { ChromeProfiles } from "./settings-profiles.tsx";
import { Projects } from "./settings-projects.tsx";
import { Secrets } from "./settings-secrets.tsx";
import { SETTINGS_PARTS, settingsPart } from "./settings-parts.ts";
import type { SettingsPart } from "./settings-parts.ts";
import { VoiceSettings } from "./settings-voice.tsx";
import { Members } from "./settings-workspace.tsx";
import { isListed } from "./connector-rows.ts";

const ICONS: Record<SettingsPart, () => ReactNode> = {
  connections: ConnectionsIcon,
  secrets: KeyIcon,
  details: DetailsIcon,
  projects: ProjectsIcon,
  profiles: ProfilesIcon,
  sandbox: SandboxIcon,
  members: MembersIcon,
  appearance: AppearanceIcon,
  notifications: BellIcon,
  voice: VoiceIcon,
  platform: PlatformIcon,
};

/** What belongs together in the index, apart from the rest. */
const INDEX: ReadonlyArray<ReadonlyArray<SettingsPart>> = [
  ["connections", "secrets", "details"],
  ["projects", "sandbox", "profiles", "members"],
  ["appearance", "notifications", "voice", "platform"],
];
const PARTS = INDEX.flat();
// agent-default (not a user rule): 2026-12-30 — how many rows stand in for each part until it is read.
const COVER_ROWS: Record<SettingsPart, number> = {
  connections: 6,
  secrets: 4,
  details: 4,
  projects: 4,
  sandbox: 2,
  profiles: 2,
  members: 2,
  appearance: 1,
  notifications: 1,
  voice: 3,
  platform: 3,
};
/** What is kept on the device, and so can be changed without a connection. */
const ON_DEVICE: ReadonlySet<SettingsPart> = new Set(["appearance", "voice"]);

// agent-default (not a user rule): 2026-12-28 — how far below the top of what scrolls a part counts as read.
const READ_AT = 96;

type Heading = { part: SettingsPart; top: number };

function headingsOf(scroller: HTMLElement): Array<Heading> {
  const start = scroller.getBoundingClientRect().top - scroller.scrollTop;
  return PARTS.flatMap((part) => {
    const element = scroller.querySelector(`[data-part="${part}"]`);
    return element === null ? [] : [{ part, top: element.getBoundingClientRect().top - start }];
  });
}

/** Which part is being read. Towards the end the line it is read at moves down, as the last parts never reach the top. */
function partAt(scroller: HTMLElement, headings: ReadonlyArray<Heading>): SettingsPart | undefined {
  const { clientHeight: height, scrollHeight, scrollTop } = scroller;
  const left = Math.max(scrollHeight - height - scrollTop, 0);
  const nearEnd = scrollHeight > height ? Math.max(1 - left / height, 0) ** 2 : 0;
  const line = scrollTop + READ_AT + nearEnd * (height - READ_AT);
  return headings.findLast(({ top }) => top <= line)?.part;
}

/** The part being read, and the way to go to another. One gone to stays in place while what is above it loads. */
function useReading(asked: SettingsPart | undefined) {
  const scroller = useRef<HTMLDivElement>(null);
  const aim = useRef(asked);
  const [part, setPart] = useState<SettingsPart>(asked ?? "connections");
  const show = useCallback((behavior: ScrollBehavior) => {
    scroller.current
      ?.querySelector(`[data-part="${aim.current}"]`)
      ?.scrollIntoView({ behavior, block: "start" });
  }, []);
  const goTo = (next: SettingsPart) => {
    aim.current = next;
    setPart(next);
    show("smooth");
  };
  useLayoutEffect(() => {
    if (asked !== undefined) {
      aim.current = asked;
      show("instant");
    }
  }, [asked, show]);
  useEffect(() => {
    const element = scroller.current;
    const content = element?.firstElementChild;
    if (element === null || content === null || content === undefined) {
      return undefined;
    }
    let headings = headingsOf(element);
    const heard = new AbortController();
    const { signal } = heard;
    const letGo = () => {
      aim.current = undefined;
    };
    for (const kind of ["pointerdown", "touchstart", "wheel"]) {
      element.addEventListener(kind, letGo, { passive: true, signal });
    }
    window.addEventListener("keydown", letGo, { signal });
    element.addEventListener(
      "scroll",
      () => {
        const read = aim.current ?? partAt(element, headings);
        if (read !== undefined) {
          setPart(read);
        }
      },
      { passive: true, signal },
    );
    const grown = new ResizeObserver(() => {
      headings = headingsOf(element);
      if (aim.current !== undefined) {
        show("instant");
      }
    });
    grown.observe(content);
    for (const section of element.querySelectorAll(".settings-part")) {
      grown.observe(section);
    }
    return () => {
      heard.abort();
      grown.disconnect();
    };
  }, [show]);
  return { scroller, part, goTo };
}

/**
 * Your sign-ins, keys, connections and secrets, whose values go in here and are never shown again. All parts are on
 * one page, with an index that follows along: across the top of a phone, and beside them on a wider screen.
 */
export function Settings({
  part: asked,
  agents,
}: {
  part: string | undefined;
  agents: ReadonlyArray<AgentRow> | undefined;
}) {
  const index = useRef<(part: SettingsPart) => void>(null);
  const person = useAnswer(answers.person);
  const signIns = useAnswer(answers.signIns);
  const credentials = useAnswer(answers.credentials);
  const connectors = useAnswer(answers.connectors);
  const directory = useAnswer(answers.directory);
  const secrets = useAnswer(answers.secrets);
  const details = useAnswer(answers.details);
  const projects = useAnswer(answers.projects);
  const sandbox = useAnswer(answers.sandbox);
  const profiles = useAnswer(answers.profiles);
  const workspace = useAnswer(answers.workspace);

  const reads = [
    signIns,
    credentials,
    connectors,
    directory,
    secrets,
    details,
    projects,
    profiles,
    sandbox,
    workspace,
  ];
  const failed = reads.filter(({ problem }) => problem !== undefined);
  const first = failed[0]?.problem;
  // agent-default (not a user rule): 2026-12-30 — once this share can't be read, one notice says it for all of them.
  const isMost = failed.length > reads.length / 2;
  const common =
    isMost &&
    reads.every(({ problem, value }) =>
      problem === undefined
        ? value !== undefined
        : problem.text === first?.text && problem.signedOut === first.signedOut,
    )
      ? first
      : undefined;
  const deviceOnly = common !== undefined && reads.every(({ value }) => value === undefined);
  const retry = useAction();
  const tryAgain = () =>
    void retry.run(async () => {
      await Promise.all([...reads, person].map(({ refresh }) => refresh()));
    });
  const inPart = <T,>(read: Answered<T>): Answered<T> =>
    common === undefined || read.value === undefined ? read : { ...read, problem: undefined };

  const github = credentials.value?.find(({ provider }) => provider === GITHUB);
  const connected = connectors.value?.filter(isListed).length;
  const counts: Partial<Record<SettingsPart, number | undefined>> = {
    connections: connected === undefined ? undefined : connected + (github === undefined ? 0 : 1),
    secrets: secrets.value?.length,
    projects: projects.value?.length,
    profiles: profiles.value?.length,
    members: workspace.value?.members.filter(({ disabled }) => !disabled).length,
    platform:
      credentials.value === undefined || signIns.value === undefined
        ? undefined
        : platformKeys(credentials.value, signIns.value).length,
  };

  const shown = (one: SettingsPart): ReactNode => {
    switch (one) {
      case "connections":
        return (
          <Connections
            connectors={inPart(connectors)}
            directory={inPart(directory)}
            credentials={inPart(credentials)}
          />
        );
      case "secrets":
        return <Secrets secrets={inPart(secrets)} addresses={details.value?.addresses} />;
      case "details":
        return <YourDetails details={inPart(details)} />;
      case "projects":
        return <Projects projects={inPart(projects)} agents={agents} />;
      case "sandbox":
        return (
          <SandboxSettings
            settings={inPart(sandbox)}
            showKeys={() => index.current?.("platform")}
          />
        );
      case "profiles":
        return <ChromeProfiles profiles={inPart(profiles)} />;
      case "members":
        return <Members workspace={inPart(workspace)} />;
      case "appearance":
        return <AppearanceSettings />;
      case "notifications":
        return <Notifications />;
      case "voice":
        return <VoiceSettings />;
      case "platform":
        return <PlatformKeys credentials={inPart(credentials)} signIns={inPart(signIns)} />;
    }
  };

  const needs: Record<SettingsPart, ReadonlyArray<Answered<unknown>>> = {
    connections: [connectors, directory, credentials],
    secrets: [secrets],
    details: [details],
    projects: [projects],
    sandbox: [sandbox],
    profiles: [profiles],
    members: [workspace],
    appearance: [],
    notifications: [],
    voice: [],
    platform: [credentials, signIns],
  };
  const canDraw = (one: SettingsPart) =>
    deviceOnly
      ? ON_DEVICE.has(one)
      : common === undefined || needs[one].every(({ value }) => value !== undefined);

  return (
    <Indexed
      index={index}
      asked={settingsPart(asked)}
      counts={counts}
      deviceOnly={deviceOnly}
      notice={<Notice problem={common} {...(retry.pending ? {} : { retry: tryAgain })} />}
    >
      <div className="settings-parts">
        <InOrder
          says="Loading your settings…"
          parts={PARTS.filter(canDraw).map((one) => {
            const Icon = ICONS[one];
            return {
              key: one,
              needs: needs[one],
              cover: <RowsCover hasTitle rows={COVER_ROWS[one]} />,
              content: (
                <>
                  <h2>
                    <Icon />
                    {SETTINGS_PARTS[one]}
                  </h2>
                  {shown(one)}
                </>
              ),
            };
          })}
          wrap={(one, drawn) => (
            <div className="settings-part" data-part={one}>
              {drawn}
            </div>
          )}
        />
        {workspace.value !== undefined && reads.every(isSettled) && (
          <RecordingSettings workspace={workspace.value} />
        )}
        {person.value !== undefined && (
          <p className="quiet">Signed in as {person.value.displayName}</p>
        )}
      </div>
    </Indexed>
  );
}

function followPart(link: HTMLAnchorElement | null) {
  const nav = link?.closest("nav");
  if (!link || !nav) {
    return;
  }
  const fit = new ResizeObserver(() => {
    const item = link.getBoundingClientRect();
    const area = nav.getBoundingClientRect();
    if (item.top < area.top) {
      nav.scrollTop += item.top - area.top;
    } else if (item.bottom > area.bottom) {
      nav.scrollTop += item.bottom - area.bottom;
    }
  });
  fit.observe(nav);
  for (const group of nav.children) {
    fit.observe(group);
  }
  return () => fit.disconnect();
}

function Indexed({
  index,
  asked,
  counts,
  deviceOnly,
  notice,
  children,
}: {
  index: Ref<(part: SettingsPart) => void>;
  asked: SettingsPart | undefined;
  counts: Partial<Record<SettingsPart, number | undefined>>;
  deviceOnly: boolean;
  notice: ReactNode;
  children: ReactNode;
}) {
  const narrow = useNarrow();
  const { scroller, part, goTo } = useReading(asked);
  useImperativeHandle(index, () => goTo, [goTo]);
  const linkTo = (one: SettingsPart) => ({
    href: `/settings/${one}`,
    "aria-current": part === one ? ("page" as const) : undefined,
    onClick: (event: MouseEvent) => {
      if (!event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        goTo(one);
      }
    },
  });

  return (
    <section className="chat settings-page" aria-label="Settings">
      <header className="bar">
        <button
          type="button"
          className="icon only-narrow"
          aria-label="All agents"
          onClick={() => back(placePath())}
        >
          <BackIcon />
        </button>
        <h1 className={deviceOnly ? "shown" : undefined}>Settings</h1>
        {narrow && !deviceOnly && <Strip part={part} linkTo={linkTo} />}
      </header>
      {notice}
      <div className="scroll" ref={scroller}>
        <div className="rows settings">
          {!narrow && !deviceOnly && (
            <nav className="settings-index" aria-label="Settings">
              {INDEX.map((parts) => (
                <div key={parts[0]}>
                  {parts.map((one) => {
                    const Icon = ICONS[one];
                    const count = counts[one] ?? 0;
                    return (
                      <a
                        key={one}
                        className="item-head"
                        ref={part === one ? followPart : undefined}
                        {...linkTo(one)}
                      >
                        <Icon />
                        <span className="what">{SETTINGS_PARTS[one]}</span>
                        {count > 0 && <span className="value quiet">{count}</span>}
                      </a>
                    );
                  })}
                </div>
              ))}
            </nav>
          )}
          {children}
        </div>
      </div>
    </section>
  );
}

/** The index on a phone, which keeps the part being read in view. */
function Strip({
  part,
  linkTo,
}: {
  part: SettingsPart;
  linkTo: (part: SettingsPart) => ComponentProps<"a">;
}) {
  const strip = useRef<HTMLElement>(null);
  useEffect(() => glideRow(strip.current), []);
  useEffect(() => {
    const element = strip.current;
    const current = element?.querySelector<HTMLElement>("[aria-current]");
    if (element !== null && current !== null && current !== undefined) {
      const { left, width } = current.getBoundingClientRect();
      const by = left + width / 2 - element.getBoundingClientRect().left - element.clientWidth / 2;
      element.scrollBy({ left: by, behavior: "smooth" });
    }
  }, [part]);
  return (
    <nav className="settings-strip" aria-label="Settings" ref={strip}>
      {PARTS.map((one) => (
        <a key={one} {...linkTo(one)}>
          {SETTINGS_PARTS[one]}
        </a>
      ))}
    </nav>
  );
}
