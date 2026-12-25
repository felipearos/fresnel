import * as React from "react"

const MOBILE_BREAKPOINT = 768

/** The same answer before the hook has it: its first render, and what runs outside one. */
export const isMobileNow = (): boolean => window.innerWidth < MOBILE_BREAKPOINT

export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState<boolean | undefined>(undefined)

  React.useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`)
    const onChange = () => {
      setIsMobile(window.innerWidth < MOBILE_BREAKPOINT)
    }
    mql.addEventListener("change", onChange)
    setIsMobile(window.innerWidth < MOBILE_BREAKPOINT)
    return () => mql.removeEventListener("change", onChange)
  }, [])

  return !!isMobile
}

/**
 * `useIsMobile`, right from the first frame, where that one always says no.
 * For a page whose phone view is another one altogether: the wide one would be
 * drawn first, with its own read and another height under a restored scroll.
 */
export function usePhone(): boolean {
  const mobile = useIsMobile()
  const [first] = React.useState(() => window.innerWidth < MOBILE_BREAKPOINT)
  const [answered, setAnswered] = React.useState(false)
  // Runs with the hook's own effect, so its answer is in the same render.
  React.useEffect(() => setAnswered(true), [])
  return answered ? mobile : first
}
