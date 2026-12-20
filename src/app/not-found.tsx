import Link from "next/link";

export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-3 px-4 text-center">
      <h1 className="text-xl font-semibold text-white">Not found</h1>
      <p className="text-sm text-ink-200">That ad or brand isn&apos;t in the archive.</p>
      <Link
        href="/"
        className="tap inline-flex items-center justify-center rounded-full bg-accent px-4 text-sm font-semibold text-white"
      >
        Back to feed
      </Link>
    </div>
  );
}
