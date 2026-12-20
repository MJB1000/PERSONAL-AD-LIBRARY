import Link from "next/link";
import type { Brand } from "@/lib/types";

const LANE = "creative-swipe";

export function AwaitingCard({ brand }: { brand: Brand }) {
  return (
    <Link
      href={`/ads/${LANE}/${brand.slug}`}
      className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-white/12 bg-ink-800/40 p-6 text-center"
    >
      <span className="text-sm font-semibold text-ink-100">{brand.name}</span>
      <span className="rounded-full bg-white/5 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-ink-200">
        Awaiting capture
      </span>
      <span className="text-xs text-ink-300">Brand · no ads yet</span>
    </Link>
  );
}
