import { ANGLES, HOOKS, OFFERS } from "./insightFilters";

/** Tag chips on a card. Unknown vocabulary is already dropped. */
export type PublicTags = {
  hook: string | null;
  angles: string[];
  offer: string[];
  format: "image" | "video" | null;
  production: "ugc" | "produced" | null;
};

export type PublicInsight = {
  tags: PublicTags | null;
  has_transcript: boolean;
  transcript_empty: boolean | null;
};

export const EMPTY_PUBLIC_INSIGHT: PublicInsight = {
  tags: null,
  has_transcript: false,
  transcript_empty: null,
};

type InsightLike = {
  transcript: string;
  transcript_empty: boolean | null;
  tags: {
    hook: string | null;
    angles: string[];
    offer: string[];
    format: "image" | "video" | null;
    production: "ugc" | "produced" | null;
  };
};

const HOOK_SET = new Set<string>(HOOKS);
const ANGLE_SET = new Set<string>(ANGLES);
const OFFER_SET = new Set<string>(OFFERS);

/** Card fields for one insight row. Does not include the transcript text. */
export function presentInsight(row: InsightLike | null | undefined): PublicInsight {
  if (!row) return EMPTY_PUBLIC_INSIGHT;
  const tags: PublicTags = {
    hook: row.tags.hook && HOOK_SET.has(row.tags.hook) ? row.tags.hook : null,
    angles: row.tags.angles.filter((angle) => ANGLE_SET.has(angle)),
    offer: row.tags.offer.filter((offer) => OFFER_SET.has(offer)),
    format: row.tags.format,
    production: row.tags.production,
  };
  const hasTags = Boolean(
    tags.hook || tags.angles.length || tags.offer.length || tags.format || tags.production
  );
  return {
    tags: hasTags ? tags : null,
    has_transcript: row.transcript_empty === false && row.transcript.trim().length > 0,
    transcript_empty: row.transcript_empty,
  };
}
