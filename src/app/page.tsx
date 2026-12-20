import { Suspense } from "react";
import { ViewerApp } from "@/components/viewer/ViewerApp";

export default function HomePage() {
  return (
    <Suspense fallback={<HomeFallback />}>
      <ViewerApp />
    </Suspense>
  );
}

function HomeFallback() {
  return (
    <div className="flex h-dvh flex-col bg-ink-900">
      <div className="flex min-h-0 flex-1 flex-col gap-3 px-3 pt-4">
        <div className="skeleton h-8 w-40 rounded-full" />
        <div className="skeleton min-h-0 flex-1 rounded-2xl" />
        <div className="grid grid-cols-2 gap-2">
          <div className="skeleton h-16 rounded-2xl" />
          <div className="skeleton h-16 rounded-2xl" />
        </div>
      </div>
      <div className="grid h-16 grid-cols-3 border-t border-white/10">
        <div className="skeleton m-3 rounded-full" />
        <div className="skeleton m-3 rounded-full" />
        <div className="skeleton m-3 rounded-full" />
      </div>
    </div>
  );
}
