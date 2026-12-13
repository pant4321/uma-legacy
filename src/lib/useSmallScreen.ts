import { useSyncExternalStore } from "react";

const media = globalThis.matchMedia?.("(max-width: 1024px)");
function subscribe(update: () => void) {
  media?.addEventListener("change", update);
  return () => media?.removeEventListener("change", update);
}

export function useSmallScreen() {
  return useSyncExternalStore(subscribe, () => media?.matches ?? false);
}
