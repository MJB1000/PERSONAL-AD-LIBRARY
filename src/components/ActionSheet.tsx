"use client";

import { useEffect } from "react";

export type ActionSheetItem = {
  label: string;
  onClick: () => void;
  destructive?: boolean;
};

export function ActionSheet({
  open,
  onClose,
  title,
  items,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  items: ActionSheetItem[];
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <button
        type="button"
        aria-label="Dismiss"
        className="absolute inset-0 bg-black/60 backdrop-blur-[2px]"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        className="relative z-10 w-full max-w-sm animate-in px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2"
      >
        <div className="overflow-hidden rounded-2xl border border-white/10 bg-ink-800 shadow-2xl shadow-black/50">
          {title ? (
            <p className="border-b border-white/8 px-4 py-3 text-center text-xs font-medium text-ink-200">
              {title}
            </p>
          ) : null}
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              onClick={() => {
                item.onClick();
                onClose();
              }}
              className={`tap flex w-full items-center justify-center border-b border-white/8 px-4 py-3.5 text-sm font-semibold last:border-b-0 active:bg-white/5 ${
                item.destructive ? "text-red-300" : "text-accent-soft"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="tap mt-2 flex w-full items-center justify-center rounded-2xl border border-white/10 bg-ink-700 px-4 py-3.5 text-sm font-semibold text-white active:bg-ink-600"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
