/** Short vibration where the browser allows it. Never throws. */
export function haptic(ms = 12): void {
  if (typeof navigator === "undefined") return;
  try {
    navigator.vibrate?.(ms);
  } catch {
    /* some browsers throw if vibration is blocked */
  }
}
