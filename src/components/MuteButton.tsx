"use client";

type Props = {
  muted: boolean;
  onToggle: () => void;
  className?: string;
};

export function MuteButton({ muted, onToggle, className = "" }: Props) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onToggle();
      }}
      aria-label={muted ? "Unmute" : "Mute"}
      className={`tap inline-flex h-11 w-11 items-center justify-center rounded-full bg-black/70 text-white shadow-lg backdrop-blur-sm ring-1 ring-white/20 active:bg-black/90 ${className}`}
    >
      {muted ? <MutedIcon /> : <UnmutedIcon />}
    </button>
  );
}

function MutedIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M11 5L6 9H2v6h4l5 4V5z"
        fill="currentColor"
        opacity="0.95"
      />
      <path
        d="M23 9l-6 6M17 9l6 6"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function UnmutedIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M11 5L6 9H2v6h4l5 4V5z"
        fill="currentColor"
        opacity="0.95"
      />
      <path
        d="M15.5 8.5a5 5 0 010 7M18.5 5.5a9 9 0 010 13"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}
