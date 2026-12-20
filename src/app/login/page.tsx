"use client";

import { FormEvent, Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { safeNextPath } from "@/lib/safeNext";

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const from = searchParams.get("from") || "/";
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "Login failed");
        setBusy(false);
        return;
      }
      router.replace(safeNextPath(from));
      router.refresh();
    } catch {
      setError("Network error");
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={onSubmit}
      className="w-full max-w-sm space-y-4 rounded-2xl border border-white/10 bg-ink-800/90 p-6 shadow-2xl shadow-black/40"
    >
      <div>
        <p className="text-[11px] font-medium uppercase tracking-[0.18em] text-accent-soft">
          Private
        </p>
        <h1 className="mt-1 text-xl font-semibold text-white">Ad Archive</h1>
        <p className="mt-1 text-sm text-ink-200">
          Enter the viewer password to continue.
        </p>
      </div>
      <label className="block">
        <span className="sr-only">Password</span>
        <input
          type="password"
          name="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Password"
          className="tap w-full rounded-xl border border-white/10 bg-ink-900 px-4 text-base text-white outline-none ring-accent placeholder:text-ink-300 focus:ring-2"
          required
        />
      </label>
      {error ? (
        <p className="text-sm text-red-400" role="alert">
          {error}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={busy}
        className="tap w-full rounded-full bg-accent text-sm font-semibold text-white shadow-lg shadow-accent/30 disabled:opacity-60"
      >
        {busy ? "Unlocking…" : "Unlock"}
      </button>
    </form>
  );
}

export default function LoginPage() {
  return (
    <div className="flex min-h-dvh items-center justify-center px-4">
      <Suspense
        fallback={
          <div className="text-sm text-ink-200">Loading…</div>
        }
      >
        <LoginForm />
      </Suspense>
    </div>
  );
}
