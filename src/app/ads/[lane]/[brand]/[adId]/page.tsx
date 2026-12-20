import { notFound, redirect } from "next/navigation";
import { isSafeAdKey } from "@/lib/removals";

type Props = { params: Promise<{ lane: string; brand: string; adId: string }> };

export const dynamic = "force-dynamic";

/** Old ad links open that creative from the brand. */
export default async function AdPage({ params }: Props) {
  const { lane, brand, adId } = await params;
  if (lane !== "creative-swipe") notFound();
  if (!isSafeAdKey(brand, adId)) notFound();
  redirect(
    `/?tab=brands&brand=${encodeURIComponent(brand)}&ad=${encodeURIComponent(adId)}`
  );
}
