// Pure mapping from native `OpenProgress` events to UI opening state.

import type { OpenProgress, OpenStage } from "kmviewer-native";

export interface OpeningStatus {
  stage: OpenStage | null;
  /** Overall completion in `0..1`, or `null` while indeterminate. */
  fraction: number | null;
  bytesDone: number | null;
  bytesTotal: number | null;
  /** Whether this open staged a network file first (shifts later stages). */
  copied: boolean;
}

/** Share of the bar owned by copying a network-volume file locally. */
const COPY_BAND = 0.85;

/** Label shown next to the opening progress bar for `stage`. */
export function openStageLabel(stage: OpenStage | null): string {
  switch (stage) {
    case "copy":
      return "Copying from network…";
    case "read":
      return "Reading file…";
    case "index":
      return "Indexing archive…";
    case "layout":
      return "Typesetting book…";
    default:
      return "Opening…";
  }
}

/** Compact byte count for progress readouts (`512 B`, `12.4 MB`, `1.2 GB`). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  const gb = mb / 1024;
  return `${gb < 10 ? gb.toFixed(1) : Math.round(gb)} GB`;
}

/** Folds a native `OpenProgress` event into a monotonic `OpeningStatus`.
 * Network copies fill 0–85%; byte reads fill 0–70% locally (85–95% after a
 * copy); sequential archive scans fill the remainder; indeterminate stages
 * (`layout`, directory scans without byte offsets) yield `fraction: null`. */
export function reduceOpenProgress(prev: OpeningStatus | null, event: OpenProgress): OpeningStatus {
  const copied = (prev?.copied ?? false) || event.stage === "copy";
  const done = typeof event.bytesDone === "number" && Number.isFinite(event.bytesDone) ? event.bytesDone : null;
  const total = typeof event.bytesTotal === "number" && Number.isFinite(event.bytesTotal) ? event.bytesTotal : null;
  const ratio = done !== null && total !== null && total > 0 ? Math.min(1, Math.max(0, done / total)) : null;

  let fraction: number | null = null;
  if (ratio !== null) {
    switch (event.stage) {
      case "copy":
        fraction = ratio * COPY_BAND;
        break;
      case "read":
        fraction = copied ? COPY_BAND + ratio * 0.1 : ratio * 0.7;
        break;
      case "index":
        fraction = copied ? 0.95 + ratio * 0.05 : 0.7 + ratio * 0.3;
        break;
      default:
        fraction = null;
    }
  }
  // The bar never moves backwards within one open.
  if (fraction !== null && prev?.fraction != null && fraction < prev.fraction) {
    fraction = prev.fraction;
  }
  return { stage: event.stage, fraction, bytesDone: done, bytesTotal: total, copied };
}
