# Design system

Ad Archive Viewer is a dark-only, mobile-first creative swipe UI. The live shell is `ViewerApp` at `/`. Older browse/watch components remain in `src/components/` but are not mounted by the current App Router pages.

## Visual language

- Canvas: `ink-900` (`#0a0a0b`) with two fixed accent radial glows.
- Panels: `ink-700` / `ink-800`, hairline `border-white/10`, backdrop blur on navigation.
- Shape: pills and chips `rounded-full`; primary surfaces `rounded-2xl`; sheet tops `rounded-t-3xl` (desktop `md:rounded-3xl`).
- Motion: `.pressable` 80ms, active scale `0.97`; `.watch-slide` 180ms ease-out; `.skeleton` pulse. `prefers-reduced-motion: reduce` disables those animations.
- Touch: `.tap` is `min-h-11 min-w-11` (44×44px). Votes and swipes call `haptic()`.
- Sheets: bottom-aligned on small screens (`items-end`), centered from `md` (768px).

Semantic action colours use Tailwind defaults, not extra tokens:

- Upvote / restore: `bg-emerald-500`, `shadow-emerald-500/25`
- Downvote / delete: `bg-rose-500`, `shadow-rose-500/25`
- Errors: `text-rose-300`, toaster `bg-rose-600`
- Warnings: `text-amber-200`
- Login error: `text-red-400`

## Colour tokens

From `tailwind.config.ts`:

| Token | Hex |
|-------|-----|
| `ink-50` | `#f4f4f5` |
| `ink-100` | `#e4e4e7` |
| `ink-200` | `#a1a1aa` |
| `ink-300` | `#71717a` |
| `ink-400` | `#52525b` |
| `ink-500` | `#3f3f46` |
| `ink-600` | `#27272a` |
| `ink-700` | `#1c1c1f` |
| `ink-800` | `#141416` |
| `ink-900` | `#0a0a0b` |
| `accent` | `#7c6af5` |
| `accent-soft` | `#9b8cff` |
| `accent-muted` | `#4c3fb8` |

From `src/app/globals.css` and layout:

| Usage | Value |
|-------|--------|
| `:root` | `color-scheme: dark` |
| Body | `bg-ink-900 text-ink-50 antialiased` |
| Glow 1 | `radial-gradient(ellipse 80% 50% at 50% -20%, rgba(124, 106, 245, 0.18), transparent)` |
| Glow 2 | `radial-gradient(ellipse 60% 40% at 100% 0%, rgba(76, 63, 184, 0.12), transparent)` |
| Skeleton fill | `rgba(255, 255, 255, 0.08)` |
| Theme / PWA colours | `#0a0a0b` |
| `--curation-toast-bottom` | Vote: `calc(env(safe-area-inset-bottom) + 4.75rem + 6.75rem)`; other tabs: `calc(env(safe-area-inset-bottom) + 5rem)` |

There is no light theme and no `paper` token.

## Typography

`font-sans` is the system stack: `ui-sans-serif`, `system-ui`, `-apple-system`, `BlinkMacSystemFont`, `Segoe UI`, `Roboto`, `Helvetica Neue`, `Arial`, `sans-serif`. No webfonts are loaded.

| Role | Classes |
|------|---------|
| Eyebrow | `text-[11px] font-medium uppercase tracking-[0.18em] text-accent-soft` |
| Filter section label | `text-[11px] font-semibold uppercase tracking-wide text-ink-300` |
| Mobile tab label | `text-[11px] font-semibold` |
| Desktop tab label | `md:text-sm` |
| Body | `text-xs`, `text-sm`, `text-base` |
| Headings | `text-lg` / `text-xl` / `text-2xl` `font-semibold text-white` |
| Vote / overlay copy | `text-[15px] leading-relaxed text-ink-50` |
| Counts | `tabular-nums` |
| IG processing id | `font-mono text-xs` |

## Layout

Root shell: `flex h-dvh flex-col md:flex-row`.

| Region | Mobile | Desktop (`md` ≥ 768px) |
|--------|--------|-------------------------|
| Primary nav | Fixed bottom, `z-40`, `bg-ink-900/95 backdrop-blur-md`, safe-area padding | Left rail `md:w-56`, full height, right border |
| Branding | Hidden | Eyebrow + “Ad Archive” |
| Tabs | `grid grid-cols-3` — Vote, File, Brands | Vertical stack |
| Lock | Vote: top-right text control | Pill at the bottom of the rail |
| Main | `flex-1 overflow-y-auto` with bottom padding for the tab bar | `md:pb-0` |

PWA (`layout.tsx`, `manifest.webmanifest`): `display: standalone`, `start_url: /`, `viewportFit: cover`, `maximumScale: 1`, share target `GET /share-target`.

Content widths: swipe/brand grids `max-w-5xl`, brands list `max-w-3xl`, login `max-w-sm`, share target `max-w-md`.

Z-index: badges/mute `z-10`, IG download menu `z-20`, bottom nav `z-40`, overlays/sheets `z-50`, toaster `z-[60]`, AD DROP dialog `z-[70]`, IG embed preview `z-[80]`.

## Breakpoints

Tailwind defaults: `sm` 640px, `md` 768px, `lg` 1024px. Extra Instagram grids: `min-[520px]` two columns, `min-[1024px]` three, `min-[1440px]` four.

Card grids: `grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4`.

`FilterBar` extra filters collapse on small screens and stay visible from `md`. The mobile panel is `max-h-[45vh] overflow-y-auto`.

## Vote tab ergonomics

`VoteScreen` is the home tab.

### Filters

Compact row: search (`h-9`), brand select, date-range pills, and a Filters toggle. Open state persists in `localStorage` `ad-archive-vote-filters-open`. A separate brand chip in the header opens `BrandSheet` (order: newest brands or longest running; sheet `max-h-[70dvh]`, desktop `md:max-w-md`).

### Media frame

```ts
const VOTE_MEDIA_FRAME = "min(55vh, 520px)";
```

`CreativeStage` uses that as both `height` and `minHeight`. Media is `object-contain` on black. The page scrolls; the frame does not shrink below that floor.

### Caption

Collapsed copy uses `line-clamp-3`. Expanded copy uses `max-h-28 overflow-y-auto`. Toggle labels are More / Less. `AdOverlay` clamps to `line-clamp-2` when collapsed.

### Vote buttons

`grid grid-cols-2 gap-2`. Each button is `h-11 !min-h-11 rounded-2xl text-sm font-semibold` with 18×18 icons. Upvote is emerald; downvote is rose. `aria-keyshortcuts` is `u` and `d Delete`. Undo sits above the buttons for 5 seconds.

### Keyboard

Ignored when focus is in `INPUT`, `TEXTAREA`, `SELECT`, or `contentEditable`, when the brand sheet is open, or when a modifier key is held.

| Key | Action |
|-----|--------|
| Escape | Clear `voteBrand` if set |
| Space | Play / pause video |
| D or Delete | Downvote |
| U | Upvote |
| Z | Undo last vote |
| M | Toggle mute |
| ArrowRight / ArrowDown | Next |
| ArrowLeft / ArrowUp | Previous |

A desktop hint line is `hidden md:block`.

### Swipe and tap (`CreativeStage`)

- Ignore movement under 28px on both axes.
- Horizontal swipe over 56px: left → next, right → previous.
- Vertical swipe over 64px: up → next, down → previous.
- Tap left 22% → previous; right 22% → next; centre toggles play on video.
- Container is `touch-none select-none`.

Mute button: `h-11 w-11 bg-black/70`, bottom-right of the stage. Default is muted.

## Views

There is no separate Browse or Search tab. Search is the FilterBar `q` field (debounced 250ms) on Vote and Swipe file. Brand browsing is the Brands tab.

### Vote (`/` or `tab=vote`)

Queue of unvoted ads. Header shows remaining count (`aria-live="polite"`). Empty state is “All caught up” only when the remaining count is 0. Stage, variant chips, metadata, tag chips, transcript, AD DROP, then the vote row.

### Swipe file (`tab=file`)

`SwipeFile` with sections Liked, Downvoted, AD DROP, Instagram.

- **Liked**: 4:5 grid, sort (recently liked vs longest running), multi-select, zip download, unlike. Overlay is `AdOverlay`.
- **Downvoted**: rows with thumbnail, countdown (`deletes in 17h`), Restore, Delete now.
- **AD DROP**: queued ads with status and unqueue. `AdropButton` on a creative opens a note dialog.
- **Instagram**: `InstagramSection` — paste form, IG filters, cards. Meta FilterBar is hidden in this section.

### Brands (`tab=brands`)

Index rows:  `h-14` with an `h-14 w-11` thumbnail. Opening a brand shows a back chip, title, Sort, and the same 4:5 grid. Sort options: Recent, Oldest, Longest running, Brand A–Z. Window: Last 14 days or All time. Deep link `ad` opens `AdOverlay` with upvote/downvote.

### Login and share target

Login is a centered card (`rounded-2xl bg-ink-800/90`). Share target uses the same card language and links to `/?tab=file&section=ig`.

### Legacy routes

`/ads/creative-swipe/...` only redirect into the shell.

## Card anatomy

### Grid tile (Liked / Brands)

1. Media: `aspect-[4/5] rounded-2xl bg-ink-700 overflow-hidden`, `object-cover`, lazy image
2. Overlays: `SizeBadge` top-left; `RunningBadge` bottom-left when longest-running sort is on
3. Selection (Liked only): `h-7 w-7` check, `ring-2 ring-accent` when selected
4. Title: `truncate text-xs font-medium text-ink-100`
5. Tags on Liked cards

### Vote stage

`CreativeStage`, size badge, variant switch, page name + start date + optional running label, expandable copy, tags, transcript, AD DROP, vote buttons.

### `AdOverlay`

Full-screen detail: Close, title, Download, flexible stage, metadata stack, optional footer.

### Instagram card

`rounded-2xl border border-white/10 bg-ink-800`. Processing tile `h-40` or ready media `aspect-[4/5]`. Body: status, identity, badges, extracted fields, caption `line-clamp-3`, note, on-screen text, tags, transcript. Controls are `h-11`. Download sits in the row from `min-[1024px]` and behind a menu below that.

### Downvoted / AD DROP row

Thumbnail `h-20 w-16 rounded-xl`, text stack, action buttons `rounded-xl`.

## Component inventory

### Live shell (`src/components/viewer/`)

| File | Role |
|------|------|
| `ViewerApp.tsx` | Tabs, URL state, lock, toast offset |
| `VoteScreen.tsx` | Vote queue |
| `SwipeFile.tsx` | Liked / Downvoted / AD DROP / IG sections |
| `BrandsScreen.tsx` | Brand index and brand grid |
| `FilterBar.tsx` | Search and insight filters |
| `CreativeStage.tsx` | Media, swipe, tap, mute |
| `AdOverlay.tsx` | Full-screen ad |
| `VariantControls.tsx` | Size badge, running badge, variant switch |
| `InsightBits.tsx` | Tag chips, transcript, AD DROP button |
| `InstagramSection.tsx` | Instagram saves UI |

### Shared

| File | Role |
|------|------|
| `CurationToaster.tsx` | Downvote undo and errors |
| `MuteButton.tsx` | Mute control |
| `Toast.tsx` | Short message |
| `DownvoteSync.tsx` | Align device downvotes with the server |

### Legacy (not mounted by current pages)

`AdBrowser`, `AdCard`, `AdGrid`, `AdVideoPlayer`, `Header`, `WatchScreen`, `WatchEntry`, `ActionSheet`, `BrandChips`, `BrandSidebar`, `DownvotedList`, `DownvoteBanner`, `AwaitingCard`, `DetailHero`, `DetailActions`, `DownloadCreativeButton`, `VoteButtons`.

### Hooks

| Hook | Role |
|------|------|
| `useLikeSync` | Server-synced likes |
| `useAdropQueue` | AD DROP queue |
| `useMutePreference` | Persisted mute |
| `useMediaRetry` | Media stall/error retry |
| `useAdVotes`, `useNewAds` | Legacy local vote / “new” badges |

## Accessibility

- `nav aria-label="Primary"`; swipe sections use `role="tablist"`
- Vote remaining count is `aria-live="polite"`
- Sheets and overlays use `role="dialog"`
- Filters, captions, and transcripts expose `aria-expanded`
- Vote buttons expose `aria-keyshortcuts`
- Search and password fields have `sr-only` labels
- Media failure, login error, and curation error use `role="alert"`
- Decorative SVGs are `aria-hidden`
- Reduced motion is honoured in `globals.css`
