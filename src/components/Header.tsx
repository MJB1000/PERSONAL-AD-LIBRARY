"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";

export function Header({ subtitle }: { subtitle?: string }) {
  const router = useRouter();

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  return (
    <header className="sticky top-0 z-40 border-b border-white/5 bg-ink-900/85 backdrop-blur-md">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
        <Link href="/" className="tap flex flex-col justify-center">
          <span className="text-[11px] font-medium uppercase tracking-[0.18em] text-accent-soft">
            Creative swipe
          </span>
          <span className="text-base font-semibold tracking-tight text-white">
            Ad Archive
          </span>
          {subtitle ? (
            <span className="text-xs text-ink-200">{subtitle}</span>
          ) : null}
        </Link>
        <button
          type="button"
          onClick={logout}
          className="tap rounded-full border border-white/10 bg-ink-700 px-3 text-xs font-medium text-ink-100 active:bg-ink-600"
        >
          Lock
        </button>
      </div>
    </header>
  );
}
