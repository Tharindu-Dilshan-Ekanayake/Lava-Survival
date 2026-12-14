import * as THREE from 'three'
import type { Room } from '@colyseus/sdk'
import type Control from '../control'
import type { EffectName } from '../audio/effects'
import { quality } from '../bloxity/quality'
import {
  ARCH_X,
  ARENA_HALF,
  HOT_HALF,
  LOBBY_Y,
  ZONE_X0,
  PHASE_END,
  PHASE_LOBBY,
  PHASE_ROUND,
  arenaEditable,
  borderAt,
  clockText,
  floodOn,
  hotOn,
  inBuildZone,
  lavaLevelAt,
  nearArena,
  timelineLine,
  zoneEditable
} from '../../../server/src/sim/lava.ts'

/**
 * Lava Survival in the browser (the rules: server/src/sim/lava.ts; the match: server/src/rooms/lavaMatch.ts).
 *
 * Draws the rising lava as one sheet over the arena, the border as a red wall, the hot zone as a gold
 * column and the bounty as a beam over the marked player (4 draw calls at most, only near the arena),
 * and the lobby arches' name boards (1 draw call, only in the lobby); nothing is allocated per frame.
 * Tells Control where the lava and the border are (it burns and hurts
 * the player), which blocks the player may change (the arena in the round, the build zone in the
 * lobby), that falls do not hurt in the lobby and that the build zone's blocks break quickly; puts a
 * player who fell off the lobby island straight back on it; and keeps the match's screens: the sidebar
 * (lava height, clock, alive, what comes next, points), the big banners, the points toasts, the lobby
 * countdown and the round's results.
 *
 * And the match's sounds (all made in audio/lavaFx.ts, effects.ts and ambient.ts, no sound files): a tick for
 * each of the lobby's last five seconds, one for each banner (BANNER_SOUNDS), the points, being out, the
 * round's end (a fanfare for the winner), and the lava boiling under the player, louder as it comes up.
 */

/** each banner's sound [effect, detune in cents]; a banner not here is silent */
const BANNER_SOUNDS: Record<string, [EffectName, number]> = {
  'THE LAVA IS RISING!': ['lava_rise', 0],
  'PVP IS NOW ENABLED!': ['horn', 0],
  'BOUNTY!': ['lava_bounty', 0],
  // (sent to the marked player just after BOUNTY!, whose sound it takes the place of: lower, darker)
  'BOUNTY ON YOU!': ['lava_bounty', -500],
  'DOUBLE POINTS!': ['reward', 0],
  'HOT ZONE!': ['achieve', 0],
  'BORDERS ARE SHRINKING!': ['lava_warn', 0],
  'FINAL FLOOD!': ['lava_flood', 0],
  'BUILD ZONE': ['pop', 0]
}

/** the lava is heard boiling from this many blocks over it (louder the nearer, and in the final flood) */
const BOIL_HEARD = 14

/** the lava sheet's side (it reaches past the arena so its edge is lost in the fog) */
const SHEET = 2 * (ARENA_HALF + 72)

/**
 * the lobby arches' name boards: a canvas row each (512 x 64, so the canvas is 512 x 256), drawn once;
 * on the beams they are BOARD_SIDE x BOARD_TALL blocks (8 : 1 like a row), readable from the island's middle
 */
const BOARD_TEXT = ['BUILD ZONE', 'BACK TO LOBBY', 'LOBBY']
const BOARD_ROWS = 4
const BOARD_W = 512
const BOARD_H = 64
const BOARD_SIDE = 6
const BOARD_TALL = 0.75

const lavaVertex = /* glsl */ `
varying vec2 vWorld;
#include <fog_pars_vertex>
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xz;
  vec4 mvPosition = viewMatrix * world;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`
// pixel-art lava: 16 texels a block, slow churning blobs, bright seams
const lavaFragment = /* glsl */ `
uniform float uTime;
varying vec2 vWorld;
#include <fog_pars_fragment>
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  vec2 px = floor(vWorld * 16.0) / 16.0;
  float n = noise(px * 1.3 + vec2(uTime * 0.11, uTime * 0.07)) * 0.65 + noise(px * 3.1 - vec2(uTime * 0.05, uTime * 0.13)) * 0.35;
  float seam = smoothstep(0.42, 0.5, n) * (1.0 - smoothstep(0.5, 0.6, n));
  vec3 deep = vec3(0.62, 0.09, 0.02);
  vec3 hot = vec3(0.98, 0.42, 0.04);
  vec3 col = mix(deep, hot, smoothstep(0.25, 0.75, n));
  col = mix(col, vec3(1.0, 0.86, 0.32), seam * 0.85);
  gl_FragColor = vec4(col, 1.0);
  #include <fog_fragment>
}`
const wallVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = vec2(position.x + position.z, position.y);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`
const wallFragment = /* glsl */ `
uniform float uTime;
uniform vec3 uColor;
uniform float uAlpha;
varying vec2 vUv;
void main() {
  float stripe = step(0.5, fract((vUv.x * 0.08 + vUv.y * 0.02) * 4.0 - uTime * 0.4));
  gl_FragColor = vec4(uColor, uAlpha * (0.55 + 0.45 * stripe));
}`

/** a box side-walls only (no top, no bottom), one unit, from y 0 to 1 */
const wallGeometry = (() => {
  const g = new THREE.BoxGeometry(1, 1, 1)
  g.translate(0, 0.5, 0)
  // drop the top and bottom faces (groups 2 and 3 of a BoxGeometry: +y, -y)
  const index = g.getIndex()!
  const keep: number[] = []
  for (const gr of g.groups) if (gr.materialIndex !== 2 && gr.materialIndex !== 3) for (let i = 0; i < gr.count; i++) keep.push(index.getX(gr.start + i))
  g.setIndex(keep)
  g.clearGroups()
  return g
})()

const wallMaterial = (color: number, alpha: number) =>
  new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color(color) }, uAlpha: { value: alpha } },
    vertexShader: wallVertex,
    fragmentShader: wallFragment,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide
  })

export type LavaHooks = {
  /**
   * the server put the player here (feet), at full health: 'arena' (a round began) or 'lobby'.
   * false: not in the world yet (still entering): asked again once in
   */
  go(x: number, y: number, z: number, to: 'arena' | 'lobby'): boolean
  /** the player is out of the round: the death screen's words */
  out(title: string, sub: string): void
  /** the round is over (a death screen still open goes: the results show over the lobby) */
  ended(): void
}

export default class LavaMode {
  constructor(scene: THREE.Scene, control: Control, hooks: LavaHooks) {
    this.control = control
    this.hooks = hooks

    const sheetGeo = new THREE.PlaneGeometry(SHEET, SHEET)
    sheetGeo.rotateX(-Math.PI / 2)
    this.lavaMat = new THREE.ShaderMaterial({
      uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), uTime: { value: 0 } },
      vertexShader: lavaVertex,
      fragmentShader: lavaFragment,
      fog: true
    })
    this.sheet = new THREE.Mesh(sheetGeo, this.lavaMat)
    this.border = new THREE.Mesh(wallGeometry, wallMaterial(0xff3020, 0.32))
    this.hot = new THREE.Mesh(wallGeometry, wallMaterial(0xffd23c, 0.28))
    this.beam = new THREE.Mesh(wallGeometry, wallMaterial(0xff2a2a, 0.5))
    for (const m of [this.sheet, this.border, this.hot, this.beam]) {
      m.visible = false
      m.frustumCulled = false
      m.renderOrder = m === this.sheet ? 0 : 3
      scene.add(m)
    }
    // the arches' name boards: one mesh of four quads, one small texture (placed once the lobby is known)
    this.boardCanvas.width = BOARD_W
    this.boardCanvas.height = BOARD_H * BOARD_ROWS
    this.boardTex = new THREE.CanvasTexture(this.boardCanvas)
    this.drawBoards()
    // (the pixel font may still be on its way: drawn again once it is in)
    void document.fonts?.ready.then(() => this.drawBoards())
    const boardGeo = new THREE.BufferGeometry()
    boardGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(4 * 4 * 3), 3))
    boardGeo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(4 * 4 * 2), 2))
    const index: number[] = []
    for (let q = 0; q < 4; q++) index.push(q * 4, q * 4 + 1, q * 4 + 2, q * 4, q * 4 + 2, q * 4 + 3)
    boardGeo.setIndex(index)
    this.boards = new THREE.Mesh(boardGeo, new THREE.MeshBasicMaterial({ map: this.boardTex, side: THREE.DoubleSide }))
    this.boards.visible = false
    scene.add(this.boards)

    this.root.className = 'lava-ui hidden'
    this.root.innerHTML = `
      <div class="lava-side">
        <div class="ls-lines"></div>
        <div class="ls-title">POINTS</div>
        <ol class="ls-board"></ol>
      </div>
      <div class="lava-banner"><div class="lb-title"></div><div class="lb-sub"></div></div>
      <div class="lava-toasts"></div>
      <div class="lava-result hidden"><div class="lr-title"></div><div class="lr-sub"></div><div class="lr-mine"></div></div>`
    document.body.appendChild(this.root)
    this.lines = this.root.querySelector('.ls-lines')!
    this.board = this.root.querySelector('.ls-board')!
    this.banner = this.root.querySelector('.lava-banner')!
    this.toasts = this.root.querySelector('.lava-toasts')!
    this.result = this.root.querySelector('.lava-result')!
  }

  private control: Control
  private hooks: LavaHooks
  private lavaMat: THREE.ShaderMaterial
  private sheet: THREE.Mesh
  private border: THREE.Mesh
  private hot: THREE.Mesh
  private beam: THREE.Mesh
  private boards: THREE.Mesh
  private boardCanvas = document.createElement('canvas')
  private boardTex: THREE.CanvasTexture
  /** the lobby the boards were placed for (its middle) */
  private boardsX = NaN
  private boardsZ = NaN
  private root = document.createElement('div')
  private lines: HTMLElement
  private board: HTMLElement
  private banner: HTMLElement
  private toasts: HTMLElement
  private result: HTMLElement

  private room: Room | null = null
  /** in a Lava Survival room */
  active = false
  /** the match clock, run here between the server's updates */
  private clock = 0
  private heard = -999
  private time = 0
  private bannerTimer: ReturnType<typeof setTimeout> | null = null
  private resultTimer: ReturnType<typeof setTimeout> | null = null
  private linesText = ''
  private boardText = ''
  private sideTimer = 0
  /** the lobby countdown's last whole second (a tick for each of the last five) */
  private tickAt = 99
  /** a banner's sound waits a moment, so the one right after it (BOUNTY ON YOU! after BOUNTY!) takes its place */
  private bannerSound: ReturnType<typeof setTimeout> | null = null
  /** the boil last passed to the sound (only changes are) */
  private boil = 0
  private boilFlood = false
  /** the hot zone's points this round (each chimes a step higher, four steps round) */
  private hotChimes = 0

  private borderBox = { cx: 0, cz: 0, half: ARENA_HALF }
  /** a move the server asked for before the player was in the world */
  private pendingGo: { x: number; y: number; z: number; to: 'arena' | 'lobby' } | null = null
  /** the lava's surface now (-Infinity when there is none) */
  level = -Infinity
  /** the player is near the arena (else: in the lobby) */
  private atArena = false
  /** seconds before the next put-back after a fall off the lobby island */
  private rescueWait = 0

  /** Control's gate: the arena while the round is on (under the flood's cap), the build zone in the lobby */
  private mayEdit = (x: number, y: number, z: number) => {
    const ls = this.room?.state?.lava
    if (!ls) return true
    if (this.atArena) return ls.phase === PHASE_ROUND && arenaEditable(x, y, z, ls.cx, ls.cz, ls.cap, ls.half || ARENA_HALF)
    return zoneEditable(x, y, z, ls.lx, ls.lz)
  }

  /** a room was joined: listen to the match when it is a Lava Survival one */
  attach(room: Room) {
    this.room = room
    room.onMessage('lava_go', (m: { x: number; y: number; z: number; to: 'arena' | 'lobby' }) => {
      if (!m || ![m.x, m.y, m.z].every(Number.isFinite)) return
      this.hideResult()
      const to = m.to === 'arena' ? 'arena' : 'lobby'
      // still entering the world (a round began meanwhile): done as soon as the player is in
      this.pendingGo = this.hooks.go(m.x, m.y, m.z, to) ? null : { x: m.x, y: m.y, z: m.z, to }
    })
    room.onMessage('lava_banner', (m: { title?: string; sub?: string }) => {
      if (!m) return
      const title = String(m.title ?? '')
      this.showBanner(title, String(m.sub ?? ''))
      this.bannerSoundFor(title)
    })
    room.onMessage('lava_point', (m: { n?: number; why?: string }) => {
      if (!m) return
      const why = String(m.why ?? '')
      this.toast(`+${m.n ?? 1} ${why}`)
      // a kill clinks coins (higher for a double, higher still for a bounty), the hot zone chimes softly (a
      // little higher each point), the win has the round's end for its sound
      if (why === 'Hot zone') this.sound('xp', ((this.hotChimes++ % 4) - 1) * 150)
      else if (why !== 'Winner') this.sound('lava_point', why === 'Bounty claimed' ? 500 : why === 'Kill x2' ? 200 : 0)
    })
    room.onMessage('lava_out', (m: { place?: number; of?: number; by?: string }) => {
      if (!m) return
      const by = m.by ? `Slain by ${m.by}` : 'Burnt by the lava'
      this.hooks.out("YOU'RE OUT!", `#${m.place ?? '?'} of ${m.of ?? '?'} · ${by}`)
      this.sound('lava_out')
    })
    room.onMessage('lava_end', (m: { winner?: string; points?: number; place?: number; of?: number; mine?: number; kills?: number }) => {
      if (!m) return
      this.hooks.ended()
      this.showResult(m)
      this.sound(m.place === 1 ? 'fanfare' : 'lava_end')
    })
    room.onMessage('lava_burn', () => this.control.survival.damage(100))
  }

  /** left the room (or it was not a Lava Survival one) */
  detach() {
    this.room = null
    this.pendingGo = null
    this.setActive(false)
  }

  setActive(on: boolean) {
    if (on === this.active) return
    this.active = on
    this.root.classList.toggle('hidden', !on)
    document.body.classList.toggle('lava-mode', on)
    this.control.editGate = on ? this.mayEdit : null
    if (!on) {
      for (const m of [this.sheet, this.border, this.hot, this.beam, this.boards]) m.visible = false
      this.level = -Infinity
      this.control.lavaSheet = -Infinity
      this.control.border = null
      this.control.safeFall = false
      this.control.fastBreak = false
      this.hideResult()
      if (this.bannerSound) clearTimeout(this.bannerSound)
      this.bannerSound = null
      this.setBoil(0, false)
    }
  }

  update(delta: number) {
    const ls = this.active ? this.room?.state?.lava : null
    if (!ls) return
    const go = this.pendingGo
    if (go && this.hooks.go(go.x, go.y, go.z, go.to)) this.pendingGo = null
    this.time += delta
    // the clock: the server's, run on here between its updates
    if (ls.clock !== this.heard) {
      this.heard = ls.clock
      if (ls.phase !== PHASE_ROUND || Math.abs(ls.clock - this.clock) > 0.6) this.clock = ls.clock
    } else if (ls.phase === PHASE_ROUND || ls.phase === PHASE_END) this.clock += delta
    else this.clock = Math.max(0, this.clock - delta)
    // the lobby's last five seconds tick, each a little higher (only on the way down: the server's clock
    // nudging this one back up does not tick a second twice; a countdown begun again starts over)
    if (ls.phase === PHASE_LOBBY && ls.clock >= 0) {
      const sec = Math.ceil(this.clock)
      if (sec < this.tickAt) {
        this.tickAt = sec
        if (sec >= 1 && sec <= 5) this.sound('lava_tick', (5 - sec) * 120)
      } else if (sec > this.tickAt + 1) this.tickAt = sec
    } else this.tickAt = 99

    const round = ls.phase === PHASE_ROUND
    const t = this.clock
    // (the results: the lava stays where the round left it)
    const level = round ? lavaLevelAt(t, ls.base, ls.top, ls.cap) : ls.phase === PHASE_END && Number.isFinite(this.level) ? this.level : ls.base
    this.level = level
    // the arena's size is the round's (by its players; an older server sends none: the largest)
    const arenaHalf = ls.half || ARENA_HALF
    const half = round ? borderAt(t, arenaHalf) : arenaHalf
    // the arena's lava and border are where the arena is: a player waiting in the lobby is far away
    const b = this.control.body
    const atArena = nearArena(b.x, b.z, ls.cx, ls.cz)
    this.atArena = atArena
    const live = round && atArena
    this.control.lavaSheet = live ? level : -Infinity
    // (one object, filled in place: nothing allocated per frame)
    if (live) {
      this.borderBox.cx = ls.cx
      this.borderBox.cz = ls.cz
      this.borderBox.half = half
    }
    this.control.border = live ? this.borderBox : null
    // the lobby: falls do not hurt, the build zone's blocks break quickly, and a fall off the island
    // comes straight back up (the server checks too, once a second)
    this.control.safeFall = !atArena
    this.control.fastBreak = !atArena && inBuildZone(b.x, b.y, b.z, ls.lx, ls.lz)
    this.rescueWait -= delta
    if (!atArena && b.y < LOBBY_Y - 12 && !this.control.survival.dead && this.rescueWait <= 0) {
      this.rescueWait = 1
      this.hooks.go(ls.lx + 0.5, LOBBY_Y + 1, ls.lz + 0.5, 'lobby')
    }

    // the arches' name boards (the lobby)
    if (ls.lx !== this.boardsX || ls.lz !== this.boardsZ) this.placeBoards(ls.lx, ls.lz)
    this.boards.visible = !atArena

    // the sheet (near the arena; before the round the lava waits at sea level)
    this.sheet.visible = atArena
    if (atArena) {
      this.lavaMat.uniforms.uTime.value = this.time
      this.sheet.position.set(ls.cx, level, ls.cz)
    }
    // the border wall (only once it means something: the round is on)
    const low = quality.get().name === 'LOW'
    this.border.visible = live
    if (live) {
      // (from under the lava to just over the flood's cap: never up past the lobby)
      this.border.position.set(ls.cx, ls.base - 4, ls.cz)
      this.border.scale.set(half * 2, ls.cap + 3 - (ls.base - 4), half * 2)
      const m = this.border.material as THREE.ShaderMaterial
      m.uniforms.uTime.value = this.time
      m.uniforms.uAlpha.value = half < arenaHalf ? 0.42 : 0.2
    }
    // the hot zone
    const hotNow = live && hotOn(t)
    this.hot.visible = hotNow
    if (hotNow) {
      this.hot.position.set(ls.hx + 0.5, level, ls.hz + 0.5)
      this.hot.scale.set(HOT_HALF * 2 + 1, low ? 24 : 48, HOT_HALF * 2 + 1)
      ;(this.hot.material as THREE.ShaderMaterial).uniforms.uTime.value = this.time
    }
    // the bounty's beam (not over yourself)
    const target = live && ls.bounty && ls.bounty !== this.room?.sessionId ? this.room?.state?.players?.get(ls.bounty) : null
    this.beam.visible = !!target && !target.dead
    if (target && this.beam.visible) {
      this.beam.position.set(target.x, target.y + 0.6, target.z)
      this.beam.scale.set(0.5, 96, 0.5)
      ;(this.beam.material as THREE.ShaderMaterial).uniforms.uTime.value = this.time
    }

    // the sidebar: a few times a second is plenty
    if ((this.sideTimer -= delta) > 0) return
    this.sideTimer = 0.2
    // the lava boiling under the player, louder as it comes up (and in the final flood); quiet once dead
    const boiling = live && !this.control.survival.dead
    this.setBoil(boiling ? Math.max(0, Math.min(1, 1 - (b.y - level) / BOIL_HEARD)) : 0, boiling && floodOn(t))
    let lines: string[]
    if (ls.phase === PHASE_LOBBY) {
      lines = [`Round ${ls.round + 1}`, `Players: ${ls.total}`, ls.clock < 0 ? 'Waiting for players...' : `Starting in ${clockText(this.clock + 0.99)}`]
    } else {
      const next = round ? timelineLine(t) : null
      lines = [
        `Lava: y${Math.max(0, Math.floor(level - ls.base))}`,
        `Time: ${clockText(round ? t : 0)}`,
        `Alive: ${ls.alive}`,
        round ? (next ? `${next.label} ${clockText(next.left + 0.99)}` : 'FINAL FLOOD!') : 'Round over'
      ]
    }
    const text = lines.join('\n')
    if (text !== this.linesText) {
      this.linesText = text
      this.lines.innerHTML = lines.map((l, i) => `<div class="${i === lines.length - 1 && round ? 'ls-next' : ''}">${escapeHtml(l)}</div>`).join('')
    }
    if (ls.board !== this.boardText) {
      this.boardText = ls.board
      let rows: [string, number, number][] = []
      try {
        rows = ls.board ? JSON.parse(ls.board) : []
      } catch {
        rows = []
      }
      this.board.innerHTML = rows.map(([name, pts, alive]) => `<li class="${alive ? '' : 'out'}"><span>${escapeHtml(name)}</span><b>${pts}</b></li>`).join('')
    }
  }

  /** the boards' canvas: dark wood, a darker frame, gold letters with a dark edge (read against the sky) */
  private drawBoards() {
    const ctx = this.boardCanvas.getContext('2d')
    if (!ctx) return
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    ctx.font = `700 38px 'Pixelify Sans', Avenir, Helvetica, Arial, sans-serif`
    for (let r = 0; r < BOARD_ROWS; r++) {
      const y = r * BOARD_H
      ctx.fillStyle = '#4a2f17'
      ctx.fillRect(0, y, BOARD_W, BOARD_H)
      ctx.fillStyle = '#563820'
      for (let k = 0; k < 3; k++) ctx.fillRect(0, y + 14 + k * 17, BOARD_W, 2)
      ctx.strokeStyle = '#24160a'
      ctx.lineWidth = 6
      ctx.strokeRect(3, y + 3, BOARD_W - 6, BOARD_H - 6)
      const text = BOARD_TEXT[r]
      if (!text) continue
      ctx.lineWidth = 7
      ctx.strokeStyle = '#1a0d04'
      ctx.strokeText(text, BOARD_W / 2, y + BOARD_H / 2 + 2)
      ctx.fillStyle = '#ffd34d'
      ctx.fillText(text, BOARD_W / 2, y + BOARD_H / 2 + 2)
    }
    this.boardTex.needsUpdate = true
  }

  /**
   * the boards onto the arches' beams round the lobby's middle (lx, lz), once: BUILD ZONE on the side
   * of each arch that faces the lobby, LOBBY / BACK TO LOBBY on the side facing the build zone
   */
  private placeBoards(lx: number, lz: number) {
    this.boardsX = lx
    this.boardsZ = lz
    const g = this.boards.geometry
    const pos = g.attributes.position as THREE.BufferAttribute
    const uv = g.attributes.uv as THREE.BufferAttribute
    const y0 = LOBBY_Y + 5 + (1 - BOARD_TALL) / 2
    const y1 = y0 + BOARD_TALL
    const zc = lz + 0.5
    const half = BOARD_SIDE / 2
    // [the beam's x, its face (-1: the west one, read looking east; 1: the east one), the canvas row]
    const quads = [
      [lx + ARCH_X, -1, 0],
      [lx + ARCH_X, 1, 2],
      [lx + ZONE_X0, -1, 0],
      [lx + ZONE_X0, 1, 1]
    ]
    for (let q = 0; q < quads.length; q++) {
      const [bx, face, row] = quads[q]
      const x = face < 0 ? bx - 0.04 : bx + 1.04
      // left and right as the reader sees them (looking east, +z is on the right; looking west, -z)
      const zl = zc + face * half
      const zr = zc - face * half
      const vt = 1 - row / BOARD_ROWS
      const vb = 1 - (row + 1) / BOARD_ROWS
      const i = q * 4
      pos.setXYZ(i, x, y0, zl)
      pos.setXYZ(i + 1, x, y0, zr)
      pos.setXYZ(i + 2, x, y1, zr)
      pos.setXYZ(i + 3, x, y1, zl)
      uv.setXY(i, 0, vb)
      uv.setXY(i + 1, 1, vb)
      uv.setXY(i + 2, 1, vt)
      uv.setXY(i + 3, 0, vt)
    }
    pos.needsUpdate = true
    uv.needsUpdate = true
    g.computeBoundingSphere()
  }

  /** a sound (only in a Lava Survival room) */
  private sound(name: EffectName, detune = 0) {
    if (this.active) this.control.audio.playEffect(name, detune)
  }

  /** a banner's sound (ROUND n: the round starting), a moment later: a banner right after it takes its place */
  private bannerSoundFor(title: string) {
    const s: [EffectName, number] | undefined = title.startsWith('ROUND ') ? ['lava_start', 0] : BANNER_SOUNDS[title]
    if (!s) return
    if (title.startsWith('ROUND ')) this.hotChimes = 0
    if (this.bannerSound) clearTimeout(this.bannerSound)
    this.bannerSound = setTimeout(() => {
      this.bannerSound = null
      this.sound(s[0], s[1])
    }, 80)
  }

  /** the lava's boil to the sound, when it changed enough to hear */
  private setBoil(near: number, flood: boolean) {
    if (flood === this.boilFlood && Math.abs(near - this.boil) < 0.03 && (near > 0 || this.boil === 0)) return
    this.boil = near
    this.boilFlood = flood
    this.control.audio.setLava(near, flood)
  }

  private showBanner(title: string, sub: string) {
    this.banner.querySelector('.lb-title')!.textContent = title
    this.banner.querySelector('.lb-sub')!.textContent = sub
    this.banner.classList.remove('show')
    void this.banner.offsetWidth
    this.banner.classList.add('show')
    if (this.bannerTimer) clearTimeout(this.bannerTimer)
    this.bannerTimer = setTimeout(() => this.banner.classList.remove('show'), 3800)
  }

  private toast(text: string) {
    const el = document.createElement('div')
    el.className = 'lava-toast'
    el.textContent = text
    this.toasts.appendChild(el)
    // at most 4 on screen
    while (this.toasts.childElementCount > 4) this.toasts.firstElementChild?.remove()
    setTimeout(() => el.remove(), 1800)
  }

  private showResult(m: { winner?: string; points?: number; place?: number; of?: number; mine?: number; kills?: number }) {
    this.result.querySelector('.lr-title')!.textContent = m.winner ? `${m.winner} WINS!` : 'NOBODY SURVIVED!'
    this.result.querySelector('.lr-sub')!.textContent = m.winner ? `${m.points ?? 0} POINTS` : 'The lava wins this time'
    this.result.querySelector('.lr-mine')!.textContent = m.place ? `You placed #${m.place} of ${m.of} · ${m.kills ?? 0} kills · ${m.mine ?? 0} points` : 'Next round starts soon'
    this.result.classList.remove('hidden')
    if (this.resultTimer) clearTimeout(this.resultTimer)
    this.resultTimer = setTimeout(() => this.hideResult(), 8500)
  }

  private hideResult() {
    this.result.classList.add('hidden')
  }
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)
