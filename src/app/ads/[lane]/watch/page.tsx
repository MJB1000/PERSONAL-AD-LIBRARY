import { notFound, redirect } from "next/navigation";
import { parseWatchParams } from "@/lib/watchQueue";

type Props = {
  params: Promise<{ lane: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export const dynamic = "force-dynamic";

/** Old Watch links open the Vote tab. A brand query becomes the one optional chip. */
export default async function WatchPage({ params, searchParams }: Props) {
  const { lane } = await params;
  if (lane !== "creative-swipe") notFound();
  const initial = parseWatchParams(await searchParams);
  const query = new URLSearchParams();
  if (initial.brand) query.set("voteBrand", initial.brand);
  const suffix = query.toString();
  redirect(suffix ? `/?${suffix}` : "/");
}
