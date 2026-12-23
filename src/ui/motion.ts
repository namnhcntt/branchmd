/** Short, interruptible animations. Everything jumps to its end state when motion is unwanted or unseen. */
export const DURATION = 240

/** `cubic-bezier(0.22, 1, 0.36, 1)`: the eased progress at time `t` (0 to 1). */
export function ease(t: number): number {
  if (t <= 0 || t >= 1) return t <= 0 ? 0 : 1
  const at = (s: number, a: number, b: number) => 3 * (1 - s) ** 2 * s * a + 3 * (1 - s) * s ** 2 * b + s ** 3
  let low = 0
  let high = 1
  for (let i = 0; i < 24; i++) {
    const mid = (low + high) / 2
    if (at(mid, 0.22, 0.36) < t) low = mid
    else high = mid
  }
  return at(low, 1, 1)
}

/** A hidden page gets no animation frames, so it must not be left on the first one. */
export const canAnimate = (): boolean =>
  document.visibilityState === 'visible' && !matchMedia('(prefers-reduced-motion: reduce)').matches

export class Tween {
  private frame = 0
  private timer = 0
  private end: (() => void) | null = null

  /** Call `step` with eased progress until it reaches 1. */
  run(step: (progress: number) => void): void {
    this.cancel()
    if (!canAnimate()) return step(1)
    const start = performance.now()
    this.end = () => step(1)
    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / DURATION))
      if (t >= 1) return this.finish()
      step(ease(t))
      this.frame = requestAnimationFrame(tick)
    }
    step(0)
    this.frame = requestAnimationFrame(tick)
    // Frames stop when the window is covered; the end state must still arrive.
    this.timer = window.setTimeout(() => this.finish(), DURATION + 80)
  }

  get running(): boolean {
    return !!this.end
  }

  /** Stop where it is. */
  cancel(): void {
    cancelAnimationFrame(this.frame)
    clearTimeout(this.timer)
    this.end = null
  }

  /** Jump to the end. */
  finish(): void {
    const end = this.end
    this.cancel()
    end?.()
  }
}
