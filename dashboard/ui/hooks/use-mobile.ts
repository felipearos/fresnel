import * as React from "react"

const MOBILE_BREAKPOINT = 768
const PHONE = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`

/** The same answer outside a render, such as in an effect. */
export const isMobileNow = (): boolean => window.innerWidth < MOBILE_BREAKPOINT

function onPhoneChange(changed: () => void) {
  const mql = window.matchMedia(PHONE)
  mql.addEventListener("change", changed)
  return () => mql.removeEventListener("change", changed)
}

/**
 * Right from the first render in the browser: an answer that came an effect
 * later would mount the desktop page on a phone for a moment, and start what
 * that page reads.
 */
export function useIsMobile() {
  return React.useSyncExternalStore(onPhoneChange, () => window.matchMedia(PHONE).matches, () => false)
}

/** The name the pages whose phone view is another one altogether ask by. One answer, so the two never disagree. */
export const usePhone = useIsMobile
