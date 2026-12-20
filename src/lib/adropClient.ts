"use client";

import type { AdropItem } from "./adropQueue";
import { viewerJson } from "./viewerFetch";

export const ADROP_EVENT = "ad-archive-adrop";

export type AdropSnapshot = {
  ready: boolean;
  items: AdropItem[];
  error: string | null;
};

const state: AdropSnapshot = {
  ready: false,
  items: [],
  error: null,
};

function publish() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(ADROP_EVENT));
}

export function getAdropSnapshot(): AdropSnapshot {
  return state;
}

export function adropKey(adId: string): boolean {
  return state.items.some((item) => item.ad_id === adId && item.status === "queued");
}

export async function refreshAdrop(): Promise<AdropItem[]> {
  const data = await viewerJson<{ items: AdropItem[] }>("/api/ads/adrop");
  state.items = data.items ?? [];
  state.ready = true;
  state.error = null;
  publish();
  return state.items;
}

async function send(body: Record<string, unknown>, optimistic: AdropItem[]): Promise<AdropItem[]> {
  const previous = state.items;
  state.items = optimistic;
  state.error = null;
  publish();
  try {
    const data = await viewerJson<{ items: AdropItem[]; reported?: { ad_id: string; reason: string }[] }>(
      "/api/ads/adrop",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    );
    state.items = data.items ?? [];
    state.ready = true;
    const kept = data.reported?.some((row) => row.reason === "sent");
    if (kept) state.error = "Already sent to AD DROP";
    publish();
    return state.items;
  } catch {
    state.items = previous;
    state.error = "Couldn't update the AD DROP queue";
    publish();
    throw new Error(state.error);
  }
}

export function queueAdrop(brandSlug: string, adId: string, note?: string): Promise<AdropItem[]> {
  const trimmed = (note ?? "").trim().slice(0, 500);
  const now = new Date().toISOString();
  const current = state.items.find((item) => item.ad_id === adId);
  const next: AdropItem = {
    ad_id: adId,
    brand: brandSlug,
    brand_name: current?.brand_name ?? "",
    note: trimmed,
    queued_at: current && current.status === "queued" ? current.queued_at : now,
    status: "queued",
  };
  const optimistic = current
    ? state.items.map((item) => (item.ad_id === adId ? next : item))
    : [next, ...state.items];
  return send({ action: "queue", brand_slug: brandSlug, ad_id: adId, note: trimmed }, optimistic);
}

export function unqueueAdrop(adId: string): Promise<AdropItem[]> {
  const optimistic = state.items.filter((item) => item.ad_id !== adId || item.status === "sent");
  return send({ action: "unqueue", ad_id: adId }, optimistic);
}
