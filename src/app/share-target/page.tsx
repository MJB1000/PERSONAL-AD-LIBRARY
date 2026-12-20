import { Suspense } from "react";
import type { Metadata } from "next";
import { ShareTarget } from "./ui";

export const metadata: Metadata = {
  title: "Save Instagram",
};

export default function ShareTargetPage() {
  return (
    <Suspense fallback={<div className="px-4 py-8 text-sm text-ink-200">Loading…</div>}>
      <ShareTarget />
    </Suspense>
  );
}
