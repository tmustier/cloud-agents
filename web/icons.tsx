import type { ReactNode } from "react";

function icon(paths: ReactNode) {
  return function Icon() {
    return (
      <svg
        viewBox="0 0 24 24"
        width="24"
        height="24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {paths}
      </svg>
    );
  };
}

export const SandboxIcon = icon(<path d="M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5m-9 5v10" />);
export const BackIcon = icon(<path d="M15 5l-7 7 7 7" />);
export const DoneIcon = icon(<path d="M5 12.5l4.5 4.5L19 7.5" />);
export const CheckedIcon = icon(
  <>
    <circle cx="12" cy="12" r="9" fill="currentColor" stroke="none" />
    <path className="tick" d="M8 12.5l3 3 5-6" strokeWidth="2.2" />
  </>,
);
export const NewIcon = icon(<path d="M12 5v14M5 12h14" />);
export const SearchIcon = icon(
  <>
    <circle cx="11" cy="11" r="6.25" />
    <path d="M16 16l4 4" />
  </>,
);
export const SendIcon = icon(<path d="M12 19V5M6 11l6-6 6 6" />);
export const AlertIcon = icon(
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.75v5" />
    <path d="M12 16h.01" strokeWidth="2.5" />
  </>,
);
export const WeakSignalIcon = icon(
  <>
    <path d="M3.5 9.5a12.5 12.5 0 0 1 17 0M6.5 13a8 8 0 0 1 11 0" opacity="0.4" />
    <path d="M9.4 16.3a4 4 0 0 1 5.2 0" />
    <path d="M12 19.5h.01" strokeWidth="2.5" />
  </>,
);
export const StopIcon = icon(
  <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" />,
);
export const ShareIcon = icon(<path d="M12 15V3.5M8 7l4-3.5L16 7M8 10.5H6v10h12v-10h-2" />);
export const MoreIcon = icon(<path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="2.75" />);
export const ChevronIcon = icon(<path d="M9 6l6 6-6 6" />);
export const CloseIcon = icon(<path d="M6 6l12 12M18 6L6 18" />);
export const PlayIcon = icon(<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" />);
export const GrowIcon = icon(<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" />);
export const ShrinkIcon = icon(<path d="M20 10h-6V4M14 10l6-6M4 14h6v6M10 14l-6 6" />);
export const PenIcon = icon(<path d="M4.5 19.5l1-4L16 5l3 3L8.5 18.5zM13.8 7.2l3 3" />);
export const MapIcon = icon(
  <path d="M9 5L3.5 7.5v12L9 17l6 2.5 5.5-2.5V5L15 7.5zM9 5v12M15 7.5v12" />,
);
export const DesktopIcon = icon(
  <>
    <rect x="3.5" y="5" width="17" height="11" rx="1.5" />
    <path d="M9 19.5h6M12 16v3.5" />
  </>,
);
export const BellIcon = icon(
  <>
    <path d="M6.5 16.5v-6a5.5 5.5 0 0 1 11 0v6l1.5 2h-14z" />
    <path d="M10 20.5a2.2 2.2 0 0 0 4 0" />
  </>,
);
export const ChangesIcon = icon(
  <>
    <path d="M12 4v7M8.5 7.5h7M8.5 17h7" />
    <rect x="4" y="2.5" width="16" height="19" rx="2.5" />
  </>,
);
export const ChatIcon = icon(
  <path d="M5.5 4.5h13a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2H12l-4.5 3.5V17h-2a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2z" />,
);
export const FilesIcon = icon(
  <>
    <path d="M13.5 3H7a1.5 1.5 0 0 0-1.5 1.5v15A1.5 1.5 0 0 0 7 21h10a1.5 1.5 0 0 0 1.5-1.5V8z" />
    <path d="M13.5 3v5h5" />
  </>,
);
export const KeyboardIcon = icon(
  <>
    <rect x="3" y="6.5" width="18" height="11" rx="2" />
    <path d="M7 10.25h.01M10.3 10.25h.01M13.7 10.25h.01M17 10.25h.01M9 14h6" />
  </>,
);
export const MicOffIcon = icon(
  <>
    <path d="M12 3a3 3 0 0 1 3 3v4.5M9 9v1.5a3 3 0 0 0 5.12 2.12" />
    <path d="M19 10.5a7 7 0 0 1-1.46 4.28M5 10.5a7 7 0 0 0 10.17 6.24M12 17.5V21M8.5 21h7M3 3l18 18" />
  </>,
);
export const TrackpadIcon = icon(
  <>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
    <path d="M3.5 14.5h17M12 14.5v5" />
  </>,
);
export const ModelsIcon = icon(
  <path d="M12 3.5l7.25 4.1v8.8L12 20.5l-7.25-4.1V7.6zM4.9 7.75L12 11.8l7.1-4.05M12 11.8v8.6" />,
);
export const ConnectionsIcon = icon(
  <path d="M10 14a4 4 0 0 0 5.7 0l3.1-3.1a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3.1 3.1a4 4 0 0 0 5.7 5.7l1-1" />,
);
export const KeyIcon = icon(
  <>
    <circle cx="8" cy="15.5" r="4" />
    <path d="M11 12.5l8-8M15.5 8l3 3" />
  </>,
);
export const AgainIcon = icon(<path d="M19.5 12a7.5 7.5 0 1 1-2.4-5.5L19.5 8.5M19.5 4v4.5H15" />);
export const SignOutIcon = icon(
  <path d="M14 4.5H7.5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2H14M10.5 12H20M16.5 8.5L20 12l-3.5 3.5" />,
);
export const DecidesIcon = icon(
  <path d="M12 20.5v-7l-6.5-8m6.5 8 6.5-8M5.5 10V5.5H10m8.5 4.5V5.5H14" />,
);
export const DetailsIcon = icon(
  <>
    <rect x="3.5" y="5" width="17" height="14" rx="2.5" />
    <circle cx="8.75" cy="10.5" r="1.75" />
    <path d="M6 15.5c.5-1.5 5-1.5 5.5 0M14.5 10h3M14.5 14h3" />
  </>,
);
export const ProjectsIcon = icon(
  <path d="M3.5 7.5v9a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2H12l-2-2.5H5.5a2 2 0 0 0-2 2z" />,
);
export const ProfilesIcon = icon(
  <>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
    <path d="M3.5 9.5h17" />
    <path d="M7 7h.01M10 7h.01" strokeWidth="2.5" />
  </>,
);
export const MembersIcon = icon(
  <>
    <circle cx="9" cy="8.5" r="3.25" />
    <path d="M3 19c.4-3.6 2.6-5 6-5s5.6 1.4 6 5M15.5 5.6a3.25 3.25 0 0 1 0 5.8M17.5 14.4c2 .5 3.2 2 3.5 4.6" />
  </>,
);
export const LinksIcon = icon(
  <path d="M10 14a4 4 0 0 0 5.7 0l3.1-3.1a4 4 0 0 0-5.7-5.7L12 6.3M14 10a4 4 0 0 0-5.7 0l-3.1 3.1a4 4 0 0 0 5.7 5.7l1.1-1.1" />,
);
export const AppearanceIcon = icon(
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none" />
  </>,
);
export const VoiceIcon = icon(<path d="M4 10.5v3M8 7.5v9M12 4.5v15M16 8.5v7M20 10.5v3" />);
export const PlatformIcon = icon(
  <>
    <rect x="4" y="4.5" width="16" height="6.5" rx="2" />
    <rect x="4" y="13" width="16" height="6.5" rx="2" />
    <path d="M7.5 7.75h.01M7.5 16.25h.01" strokeWidth="2.5" />
  </>,
);

export const MenuIcon = icon(<path d="M4 8.5h16M4 15.5h10" />);
export const FocusIcon = icon(
  <>
    <circle cx="12" cy="12" r="3.2" />
    <path d="M4 8.5V6a2 2 0 0 1 2-2h2.5M15.5 4H18a2 2 0 0 1 2 2v2.5M20 15.5V18a2 2 0 0 1-2 2h-2.5M8.5 20H6a2 2 0 0 1-2-2v-2.5" />
  </>,
);
export const ThreadsIcon = icon(<path d="M4.5 6.5h15M4.5 12h15M4.5 17.5h9" />);
export const ClockIcon = icon(
  <>
    <circle cx="12" cy="12" r="8" />
    <path d="M12 7.5V12l3 2" />
  </>,
);
export const TerminalIcon = icon(
  <>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
    <path d="M7.5 9.5l3 2.5-3 2.5M12.5 15h4" />
  </>,
);
export const ArchivePlaceIcon = icon(
  <>
    <rect x="3.5" y="4.5" width="17" height="4" rx="1.2" />
    <path d="M5 8.5V18a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 18V8.5M10 12.5h4" />
  </>,
);
export const CostIcon = icon(
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M14.6 9.4c-.4-.8-1.4-1.3-2.6-1.3-1.5 0-2.6.7-2.6 1.9s1.1 1.7 2.6 2 2.6.8 2.6 2-1.1 1.9-2.6 1.9c-1.2 0-2.2-.5-2.6-1.3M12 6.4v11.2" />
  </>,
);
export const SettingsIcon = icon(
  <>
    <path d="M4 7.5h9M17 7.5h3M4 16.5h3M11 16.5h9" />
    <circle cx="15" cy="7.5" r="2" />
    <circle cx="9" cy="16.5" r="2" />
  </>,
);

export function PinnedIcon() {
  return (
    <svg viewBox="0 -960 960 960" width="20" height="20" fill="currentColor" aria-hidden="true">
      <path d="m624-480 96 96v72H516v228l-36 36-36-36v-228H240v-72l96-96v-264h-48v-72h384v72h-48v264Z" />
    </svg>
  );
}

export const BoxIcon = icon(<rect x="4" y="4" width="16" height="16" rx="4" />);

export const TickedBoxIcon = icon(
  <>
    <rect x="4" y="4" width="16" height="16" rx="4" />
    <path d="M8.5 12.2l2.4 2.4 4.6-5" />
  </>,
);
