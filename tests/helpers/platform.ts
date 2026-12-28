/**
 * Cases that describe the app off a Mac, on whatever computer runs them (P9.77og).
 *
 * Most of the main process takes its platform as a value a test can pass in. A few places read process.platform
 * themselves (the unlock window's placement, appearance.get's Mac facts, the app menu), and a case that reaches
 * one of them without saying which platform it means gets the answer of the computer the tests run on: the one
 * the case expects on Linux and Windows, and a Mac's on a Mac.
 *
 * offAMac(), called in a describe, makes process.platform read 'linux' for the length of each of its cases when
 * the tests run on a Mac, and puts it back afterwards. On any other computer it changes nothing. What the app
 * does on a Mac has cases of its own, which say 'darwin' wherever they run.
 */
import { afterEach, beforeEach } from 'vitest'

const real = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor

export function offAMac(): void {
  beforeEach(() => {
    if (real.value === 'darwin') Object.defineProperty(process, 'platform', { ...real, value: 'linux' })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', real)
  })
}
