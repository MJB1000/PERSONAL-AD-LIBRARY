import { notFound, redirect } from "next/navigation";
import { isSafeAdKey } from "@/lib/removals";

type Props = { params: Promise<{ lane: string; brand: string }> };

export const dynamic = "force-dynamic";

/** Old brand pages open the Brands tab on that brand. */
export default async function BrandPage({ params }: Props) {
  const { lane, brand } = await params;
  if (lane !== "creative-swipe") notFound();
  if (!isSafeAdKey(brand, "x")) notFound();
  redirect(`/?tab=brands&brand=${encodeURIComponent(brand)}`);
}
