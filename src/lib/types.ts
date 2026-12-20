export type Ad = {
  lane: string;
  brand_slug: string;
  page_name: string;
  page_id: string;
  ad_id: string;
  /** Ad headline / title from Meta snapshot (not invented). */
  headline?: string | null;
  body: string;
  /** Link description / offer line from Meta snapshot. */
  description?: string | null;
  /** Snapshot caption (often domain). */
  caption?: string | null;
  cta: string | null;
  cta_type: string | null;
  is_active: boolean;
  start_date: string | null;
  end_date: string | null;
  ads_library_link: string;
  link_url: string | null;
  display_format: string | null;
  posters: string[];
  has_video: boolean;
  /** Local playable paths under public/, e.g. media/{brand}/{adId}/video.mp4 */
  videos?: string[];
  /** Raw Meta impressionsText when available (often null for commercial ads). */
  impressions_text?: string | null;
  /** Meta impressionsIndex when available; -1/unknown stored as null. */
  impressions_index?: number | null;
  /** Set when the viewer collapses size variants. Not stored in ads.json. */
  variant_group?: string;
  variant_count?: number;
  variants?: { ad_id: string; width: number | null; height: number | null; label: string }[];
  /**
   * Whole days this creative has run. For a variant group this is the
   * longest member, not necessarily the card on screen. Not stored in ads.json.
   */
  running_days?: number | null;
  /** Review tags joined at read time. Not stored in ads.json. */
  tags?: {
    hook: string | null;
    angles: string[];
    offer: string[];
    format: "image" | "video" | null;
    production: "ugc" | "produced" | null;
  } | null;
  has_transcript?: boolean;
  transcript_empty?: boolean | null;
};

export type Brand = {
  slug: string;
  name: string;
  priority: number;
  wave: string;
  website: string | null;
  meta_page_url: string | null;
  page_id: string | null;
  country: string;
  status: string;
  confidence: string;
  notes: string;
  ads_library_url?: string;
  week0_ad_count?: number;
  week0_status?: string;
  probe_ad_count?: number;
  probe_status?: string;
  pilot_role?: string;
  demote_reason?: string;
};

export type BrandsSeed = {
  source: string;
  lane: string;
  note: string;
  pilot_size: number;
  brands: Brand[];
};

export type AdSort = "recent" | "oldest" | "longest" | "brand";

/** Vote queue order. `default` is newest brand, then newest start date. */
export type VoteOrder = "default" | "longest";

export type AdTypeFilter =
  | "all"
  | "IMAGE"
  | "VIDEO"
  | "CAROUSEL"
  | "DCO"
  | "DPA";

/** Time window for the grid. Default is last 14 days (intersecting). */
export type AdTimeWindow = "14d" | "all";
