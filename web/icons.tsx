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
export const StopIcon = icon(
  <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" />,
);
export const MoreIcon = icon(<path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="2.75" />);
export const ChevronIcon = icon(<path d="M9 6l6 6-6 6" />);
export const CloseIcon = icon(<path d="M6 6l12 12M18 6L6 18" />);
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
