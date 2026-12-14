/**
 * The loading screen: index.html's #boot (built of blocks: lava rising round pillars, the bar, a step line, a tip), up from
 * the first byte. There is no title screen: it covers everything from opening the game to standing in
 * the lobby, in steps:
 *  - the game's code starting (boot.ts);
 *  - finding and joining a lobby (wait; a failed try in red while the next one waits);
 *  - the land round the player being made and drawn (show, start: until VoxelTerrain.landAround has it),
 *    then it fades out, the bar going on from where it was, the lava rising with it.
 * It comes back for a long jump (a respawn far away, the jump to the arena) when the land there is not drawn
 * yet, and when the player is out of a match (offer: why, and Play again). Meanwhile the player waits on
 * their block (Control.held) and region uploads are not held back (VoxelTerrain.loading).
 */
import type Control from '../control'
import type VoxelTerrain from '../voxel'

/** the chunks drawn round the player before the screen goes: out to this many (or the view distance) */
const NEAR = 3
/**
 * a long jump brings the screen up only when the land right round where it lands (out to this many
 * chunks) is not drawn: a jump within the land in view never flashes it (its edge comes in as on a walk)
 */
const JUMP_NEAR = 1.5
/** frames drawn with that land in before the screen fades (its buffers go up on the first) */
const SETTLE_FRAMES = 2
/** at most this long (ms) once the world is in: land that never comes still lets the player in (the pause menu works) */
const MAX_MS = 15000
/** up this long (ms) and the world never came (a failed start): away */
const NEVER_MS = 30000
/** the fade out (ms; index.html .load) */
const FADE_MS = 450

/** the tips: index.html's list (one list, shown from the first byte) */
const tips = () => (window as unknown as { __tips?: string[] }).__tips ?? []

/** the screen's insides, made here only when the page has no #boot (index.html always has it) */
const MARKUP =
  '<div class="ld-pillars"><i style="left:3%;--h:5"></i><i style="right:10%;--h:7"><b class="ld-hero"></b></i></div>' +
  '<div class="ld-lava"><div class="ld-flow"></div></div>' +
  '<div class="ld-main"><h1 class="ld-logo"><span class="ld-l">LAVA</span> <span class="ld-s">SURVIVAL</span></h1>' +
  '<div class="ld-tag">The floor is lava. Literally.</div><div class="ld-bar"><div></div></div>' +
  '<div class="ld-info"><span class="ld-step"></span><span class="ld-pct"></span></div><div class="ld-act"></div></div>' +
  '<div class="ld-tip"></div>'

export default class EnterScreen {
  constructor(terrain: VoxelTerrain, control: Control) {
    this.terrain = terrain
    this.control = control
    let el = document.getElementById('boot')
    const booting = !!el
    if (!el) {
      el = document.createElement('div')
      el.className = 'load hidden gone ld-world'
      el.setAttribute('aria-live', 'polite')
      el.innerHTML = MARKUP
      document.body.appendChild(el)
    }
    this.el = el
    const q = (s: string) => el.querySelector(s) as HTMLElement
    this.barEl = q('.ld-bar > div')
    this.stepEl = q('.ld-step')
    this.pctEl = q('.ld-pct')
    this.tipEl = q('.ld-tip')
    this.actEl = q('.ld-act')
    // up since the first byte (the game's code started under it): it stays until the player is in
    if (booting) {
      this.open = true
      this.waiting = true
      this.shown = Number(el.dataset.pct || 0) / 100
      this.pctShown = Math.floor(this.shown * 100)
      this.stepShown = this.stepEl.textContent ?? ''
    }
  }

  private terrain: VoxelTerrain
  private control: Control
  private el: HTMLElement
  private barEl: HTMLElement
  private stepEl: HTMLElement
  private pctEl: HTMLElement
  private tipEl: HTMLElement
  private actEl: HTMLElement
  /** up (fading out included) */
  open = false
  private fading = false
  /** up without a world: the game starting, a lobby being found or joined, or the player out of a match */
  private waiting = false
  /** the world is in and the player placed (until then nothing round them counts: start) */
  private started = false
  private shownAt = 0
  private openAt = 0
  /** the bar's shown part (0..1): eases to the real one, never back */
  private shown = 0
  /** where the land's part of the bar starts (after a wait: where the bar was) */
  private base = 0
  private pctShown = -1
  private stepShown = ''
  private badShown = false
  private readyFrames = 0
  private goneTimer: ReturnType<typeof setTimeout> | 0 = 0
  /** called as it starts to fade (the player can move) */
  onDone: (() => void) | null = null

  private near() {
    return Math.min(NEAR, this.terrain.radius)
  }

  /** up, or kept up: a fresh one (not up, or fading out) starts with an empty bar and a new tip */
  private up() {
    if (this.goneTimer) clearTimeout(this.goneTimer)
    this.goneTimer = 0
    if (!this.open || this.fading) {
      this.shown = 0
      this.pctShown = -1
      const list = tips()
      if (list.length) {
        this.tipEl.innerHTML = '<b>Tip:</b> '
        this.tipEl.append(list[Math.floor(Math.random() * list.length)])
      }
    }
    this.open = true
    this.fading = false
    this.el.classList.remove('hidden', 'gone')
  }

  /**
   * Up without a world: finding or joining a lobby, or why a try failed (bad: in red) while the next one
   * waits. part: the bar's place (0..1; it never goes back).
   */
  wait(text: string, bad = false, part = -1) {
    this.up()
    this.waiting = true
    this.started = false
    this.setAct(null)
    if (part >= 0) this.shown = Math.max(this.shown, part)
    this.paint(this.shown, text, bad)
  }

  /** up without a world and without the bar: why the player is not in a match, and a button (Play again) */
  offer(text: string, label: string, act: () => void) {
    this.up()
    this.waiting = true
    this.started = false
    this.shown = 0
    this.paint(0, text)
    this.setAct(label, act)
  }

  /**
   * The world chosen and coming in: up at once (as it is chosen, before the heavy part of starting it, so
   * it shows at the tap, not after it). After a wait the bar goes on from where it is.
   */
  show() {
    const goOn = this.open && !this.fading && this.waiting
    this.up()
    if (!goOn) {
      this.shown = 0
      this.pctShown = -1
    }
    this.base = this.shown
    this.waiting = false
    this.started = false
    this.setAct(null)
    this.shownAt = performance.now()
    this.readyFrames = 0
    this.paint(this.shown, 'Shaping the land')
    this.control.held = true
    this.terrain.loading = true
  }

  /** a step of its own on the bar's line while the world is not started yet (its copy got from the account) */
  step(text: string) {
    if (this.open && !this.started && !this.fading) this.paint(this.shown, text)
  }

  /** the world is in and the player placed: from now the land round them counts */
  start() {
    if (!this.open || this.fading || this.waiting) return
    this.started = true
    this.openAt = performance.now()
    this.readyFrames = 0
  }

  /** a long jump to (x, z): up only if the land right there is not drawn yet */
  showIfNeeded(x: number, z: number) {
    if (this.open) return
    const s = this.terrain.landAround(x, z, Math.min(JUMP_NEAR, this.near()))
    if (s.near >= s.nearAll) return
    this.show()
    this.start()
  }

  /** each frame, after the render: the bar, and away once the land round the player is drawn */
  update() {
    if (!this.open || this.fading || this.waiting) return
    if (!this.started) {
      if (performance.now() - this.shownAt > NEVER_MS) this.hide()
      return
    }
    const b = this.control.body
    const s = this.terrain.landAround(b.x, b.z, this.near())
    // drawing is most of the wait (made: the chunks the near ones are meshed from)
    const real = s.nearAll ? 0.35 * (s.made / s.madeAll) + 0.65 * (s.near / s.nearAll) : 1
    const target = this.base + real * (1 - this.base)
    this.shown = Math.max(this.shown, this.shown + (target - this.shown) * 0.3)
    // in, and the player on their block (a paused single player world settles when it goes on)
    const ready = s.near >= s.nearAll && (!this.control.landWait || this.control.paused)
    this.readyFrames = ready ? this.readyFrames + 1 : 0
    if (this.readyFrames > SETTLE_FRAMES || performance.now() - this.openAt > MAX_MS) {
      this.finish()
      return
    }
    this.paint(this.shown, s.near ? 'Building around you' : 'Shaping the land')
  }

  /** the bar, percent, the lava's height and the step (the page only when they change) */
  private paint(part: number, step: string, bad = false) {
    const pct = Math.floor(part * 100)
    if (pct !== this.pctShown) {
      this.pctShown = pct
      this.barEl.style.width = `${pct}%`
      this.pctEl.textContent = `${pct}%`
      this.el.style.setProperty('--lv', String(pct / 100))
    }
    if (step !== this.stepShown) {
      this.stepShown = step
      this.stepEl.textContent = step
    }
    if (bad !== this.badShown) {
      this.badShown = bad
      this.el.classList.toggle('bad', bad)
    }
  }

  /** a button under the step line (offer), or none */
  private setAct(label: string | null, act?: () => void) {
    this.el.classList.toggle('idle', !!label)
    this.actEl.textContent = ''
    if (!label) return
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'button'
    button.textContent = label
    button.addEventListener('click', () => act?.(), { once: true })
    this.actEl.appendChild(button)
    button.focus({ preventScroll: true })
  }

  /** the land is in: full bar, the player goes free, the screen fades */
  private finish() {
    this.fading = true
    this.paint(1, 'Ready!')
    performance.clearMarks('mb:shown')
    performance.mark('mb:shown')
    this.control.held = false
    this.terrain.loading = false
    this.el.classList.add('gone')
    this.goneTimer = setTimeout(() => {
      this.goneTimer = 0
      this.open = this.fading = false
      // from now under the game's own panels (as the world-entering screen always was)
      this.el.classList.add('hidden', 'ld-world')
    }, FADE_MS)
    this.onDone?.()
  }

  /** away at once (the player left the world) */
  hide() {
    if (this.goneTimer) clearTimeout(this.goneTimer)
    this.goneTimer = 0
    if (this.open && !this.waiting) {
      this.control.held = false
      this.terrain.loading = false
    }
    this.open = this.fading = this.waiting = this.started = false
    this.setAct(null)
    this.el.classList.add('hidden', 'gone', 'ld-world')
  }
}
