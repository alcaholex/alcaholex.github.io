'use client'

import { useEffect, useRef } from 'react'
import { navScroll } from './navScroll'
import * as sfx from './sound'

// Wide enough that frame gaps inside a native smooth scroll can't read as
// "scrolling stopped" — there is no isScrolling signal to check instead.
const SNAP_IDLE_MS = 120
const SNAP_DURATION_S = 0.6
const SNAP_FORWARD_THRESHOLD = 0.05

export default function SnapSection({ id, children }) {
  const stopIndex = Math.max(0, (parseInt(id?.split('-')[1], 10) || 1) - 1)
  const ref = useRef(null)

  useEffect(() => {
    let idleTimer = null
    let touching = false
    let prevProgress = null
    let committing = false

    const progressOf = () => {
      const el = ref.current
      if (!el) return 0
      return (window.innerHeight - el.getBoundingClientRect().top) / window.innerHeight
    }

    const clearIdle = () => {
      clearTimeout(idleTimer)
      idleTimer = null
    }

    const snap = () => {
      idleTimer = null
      const el = ref.current
      if (!el || touching) return

      // A nav jump passing through must finish undisturbed; check again later.
      if (navScroll.active) {
        idleTimer = setTimeout(snap, SNAP_IDLE_MS)
        return
      }

      const top = el.getBoundingClientRect().top
      const p = (window.innerHeight - top) / window.innerHeight
      if (p <= 0 || p >= 1) return

      const forward = p >= SNAP_FORWARD_THRESHOLD
      const target = window.scrollY + top - (forward ? 0 : window.innerHeight)
      if (Math.abs(target - window.scrollY) < 2) return

      if (forward) sfx.swipe(stopIndex)
      window.scrollTo({ top: target, behavior: 'smooth' })
    }

    const scheduleSnap = (p = progressOf()) => {
      clearIdle()
      if (touching || p <= 0 || p >= 1) return
      idleTimer = setTimeout(snap, SNAP_IDLE_MS)
    }

    const update = () => {
      const el = ref.current
      if (!el) return
      const progress = progressOf()

      if (
        !committing &&
        !touching &&
        !navScroll.active &&
        prevProgress !== null &&
        prevProgress <= SNAP_FORWARD_THRESHOLD &&
        progress > SNAP_FORWARD_THRESHOLD &&
        progress < 1
      ) {
        committing = true
        clearIdle()
        sfx.swipe(stopIndex)
        window.scrollTo({ top: window.scrollY + el.getBoundingClientRect().top, behavior: 'smooth' })
        setTimeout(() => {
          committing = false
        }, SNAP_DURATION_S * 1000 + 250)
      }
      prevProgress = progress

      if (!committing) scheduleSnap(progress)
    }

    const onTouchStart = () => {
      touching = true
      clearIdle()
    }
    const onTouchEnd = () => {
      touching = false
      scheduleSnap()
    }

    update()
    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    window.addEventListener('touchstart', onTouchStart, { passive: true })
    window.addEventListener('touchend', onTouchEnd, { passive: true })
    window.addEventListener('touchcancel', onTouchEnd, { passive: true })
    return () => {
      clearIdle()
      window.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      window.removeEventListener('touchstart', onTouchStart)
      window.removeEventListener('touchend', onTouchEnd)
      window.removeEventListener('touchcancel', onTouchEnd)
    }
  }, [stopIndex])

  return (
    <div ref={ref} id={id} data-navbar-theme="light" className="relative">
      {children}
    </div>
  )
}
