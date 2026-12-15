import type Control from '../control'
import { isMobile } from '../utils'
import { touchActions } from './joystick'
import { B, isAnyChest, isFurnace } from '../../../server/src/sim/blocks.ts'

/** what the hint calls a block a right-click opens (Control.openTarget) */
const nameOf = (id: number) =>
  isAnyChest(id)
    ? 'the chest'
    : id === B.barrel
      ? 'the barrel'
      : id === B.crafting_table
        ? 'the crafting table'
        : isFurnace(id)
          ? 'the furnace'
          : id === B.stonecutter
            ? 'the stonecutter'
            : 'it'

/** a mouse, its right button lit */
const MOUSE = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="3" width="12" height="18" rx="6" /><path d="M12 3v7M6 10h12" /><path class="op-lit" d="M12.8 3.9A5.2 5.2 0 0 1 17.2 9v.3h-4.4z" /></svg>`
/** the touch controls' Use button (ui/joystick/joystick.html) */
const USE = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" /><path d="M4 7.5l8 4.5 8-4.5M12 12v9" /></svg>`

/**
 * The hint under the crosshair while a chest, a crafting table, a furnace (anything a right-click opens)
 * is targeted, in reach (the user, 2026-12-15: new players did not know how to open them). How, as they
 * play: a mouse, "Right-click"; a phone with the Attack and Use buttons, "Press (Use)", and the Use
 * button pulses; a phone in tap mode, "Tap the screen". Not while a screen or the menu is open, or dead.
 * Looked at every frame (two numbers compared, nothing allocated); the DOM changes only when the block
 * looked at changes.
 */
export default class OpenPrompt {
  private control: Control
  private root = document.createElement('div')
  private how: HTMLElement
  private what: HTMLElement
  /** the block the hint is for (0: hidden), and how it said to open it */
  private shownId = 0
  private shownMode = ''
  private pulsing: HTMLElement | null = null

  constructor(control: Control) {
    this.control = control
    this.root.className = 'open-prompt hidden'
    this.root.setAttribute('aria-live', 'polite')
    this.root.innerHTML = `<span class="op-how"></span><span class="op-what"></span>`
    this.how = this.root.querySelector('.op-how') as HTMLElement
    this.what = this.root.querySelector('.op-what') as HTMLElement
    document.body.appendChild(this.root)
  }

  /**
   * every frame; free: playing, alive, no screen or menu open. A mouse not yet the game's ("Click to play",
   * Esc pressed): no hint, as no block is outlined then either (the first click only takes the mouse)
   */
  update(free: boolean) {
    const id = free && (isMobile || document.pointerLockElement) ? this.control.openTarget() : 0
    if (id === this.shownId) return
    this.shownId = id
    if (!id) {
      this.root.classList.add('hidden')
      this.pulse(null)
      return
    }
    // (a touch screen laptop can switch modes, and the phone's tap mode is a setting: looked at on each show)
    const mode = !isMobile ? 'mouse' : touchActions() === 'tap' ? 'tap' : 'button'
    if (mode !== this.shownMode) {
      this.shownMode = mode
      this.root.classList.toggle('op-touch', mode !== 'mouse')
      this.how.innerHTML =
        mode === 'mouse' ? `${MOUSE}<kbd class="op-key">Right-click</kbd>` : mode === 'button' ? `Press <span class="op-use">${USE}</span>` : 'Tap the screen'
    }
    this.what.textContent = `to open ${nameOf(id)}`
    this.root.classList.remove('hidden')
    this.pulse(mode === 'button' ? document.getElementById('tc-use') : null)
  }

  /** the Use button pulses while the hint points to it */
  private pulse(el: HTMLElement | null) {
    if (this.pulsing === el) return
    this.pulsing?.classList.remove('tc-hint')
    this.pulsing = el
    el?.classList.add('tc-hint')
  }
}
