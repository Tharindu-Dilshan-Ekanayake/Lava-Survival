/**
 * Avatar cards: other players beyond the dressed few are drawn as pictures of their own dressed avatar
 * (the user, 2026-12-15: on low graphics too, players far off must look like their own avatar - hats,
 * hair, accessories, body shape - not a plain body in their skin).
 *
 * Each look is dressed once on an avatar of our own, off screen (bloxity/avatar.ts, the same rig the
 * near players wear), and photographed into a sheet: from 8 sides, standing and at both strides (24
 * small pictures, orthographic). A player wearing it is then a card turned to the camera showing the
 * picture of the side we see them from, stepping through the strides as they walk, red when hurt,
 * squashed sneaking, lit like the world.
 *
 * Cost: one draw call per sheet in use (6 looks a sheet, at most 3), 2 triangles a player, a few numbers
 * a frame each; the photographs are taken one look at a time, one pose a frame (8 small renders), off the
 * frame's own draw call count. A sheet is 512 x 512 on a phone (1 MB; cells 32 x 48), 1024 on a computer
 * (4 MB; cells 64 x 96). Nothing is allocated per frame. A lost WebGL context takes the photographs with
 * it: they are taken again.
 */
import * as THREE from 'three'
import { RemoteAvatar } from '../bloxity/avatar'
import { isMobile } from '../utils'

/** sides photographed (every 45 degrees) and poses (standing, the two strides) */
const DIRS = 8
const POSES = 3
const PER_LOOK = DIRS * POSES
/** a sheet's grid of pictures (each 2:3), and the looks it holds */
const COLS = 16
const ROWS = 10
const LOOKS_PER_SHEET = Math.floor((COLS * ROWS) / PER_LOOK)
const MAX_SHEETS = 3
/** cards a sheet can draw at once (everyone in a room) */
const MAX_CARDS = 32
/** a sheet's size in pixels (phones: the 512 texture budget) */
const SHEET = isMobile ? 512 : 1024
const CELL_W = SHEET / COLS
const CELL_H = CELL_W * 1.5
/** what a picture shows (blocks): wide enough for the arms and a stride, tall enough for a hat; the feet this far up */
const FRAME_W = 1.6
const FRAME_H = 2.4
const FEET_UP = 0.06
/** a stride's leg swing (radians) in the pictures, and from what of a walk's stride the card shows it */
const STRIDE = 0.55
const STEP_SHOWN = 0.35
/** a stand-in this slow is standing (blocks / s) */
const WALKING = 0.6
/** a look is photographed when it has looked the same this long, and not before this or after that (ms) */
const STEADY_MS = 900
const WAIT_MIN_MS = 1200
const WAIT_MAX_MS = 12000
/** a look that could not be put on (no rig): tried again after this long (ms) */
const RETRY_MS = 30000
/** the off-screen avatar is let go when nothing is left to photograph for this long (ms) */
const IDLE_MS = 15000
const TWO_PI = Math.PI * 2
const HURT = new THREE.Color(1, 0.42, 0.42)
const WHITE = new THREE.Color(1, 1, 1)
/** the light the pictures were taken in (ambient + sun on a face turned towards it): the world's divides by it */
const BAKE_AMBIENT = 0.8
const BAKE_SUN = 0.75
const BAKE_LIGHT = BAKE_AMBIENT + BAKE_SUN * 0.6

const QUEUED = 0
const DRESSING = 1
const SHOOTING = 2
const READY = 3
const FAILED = 4

type Look = {
  key: string
  equipped: Record<string, never>
  proportions: Record<string, never>
  sheet: number
  slot: number
  refs: number
  state: number
  /** when it last lost its last wearer (ms), or failed */
  at: number
  /** how high its top is over the feet (hair, hat, a big head; blocks), measured when photographed */
  top: number
}

type Sheet = {
  target: THREE.WebGLRenderTarget
  mesh: THREE.InstancedMesh
  cell: THREE.InstancedBufferAttribute
  count: number
}

const parse = (s: string): Record<string, never> => {
  if (!s) return {}
  try {
    return JSON.parse(s)
  } catch {
    return {}
  }
}

// scratch (no allocation per frame)
const dummy = new THREE.Object3D()
const clearColor = new THREE.Color()

export default class AvatarCards {
  private scene: THREE.Scene
  private sheets: Sheet[] = []
  /** the looks by id: a sheet's slots in order (sheet x LOOKS_PER_SHEET + slot), null while free */
  private looks: (Look | null)[] = new Array(MAX_SHEETS * LOOKS_PER_SHEET).fill(null)
  private byKey = new Map<string, Look>()
  private geometry: THREE.PlaneGeometry
  private material: THREE.MeshBasicMaterial
  /** the photo studio: its own scene, lights and camera; the avatar dressed in it now and then */
  private studio = new THREE.Scene()
  private stage = new THREE.Group()
  private lens = new THREE.OrthographicCamera(-FRAME_W / 2, FRAME_W / 2, FRAME_H - FEET_UP, -FEET_UP, 0.1, 20)
  private model: RemoteAvatar | null = null
  /** the look being photographed, since when (ms), its last dressState and since when it has held */
  private current: Look | null = null
  private since = 0
  private lastState = -2
  private stateSince = 0
  private pose = 0
  private idleSince = 0
  private lostContext = false
  /** the canvas whose lost context takes the photographs with it (watched from the first shoot) */
  private canvas: HTMLCanvasElement | null = null

  constructor(scene: THREE.Scene) {
    this.scene = scene
    this.geometry = new THREE.PlaneGeometry(FRAME_W, FRAME_H)
    // feet at the origin (the card stands on them)
    this.geometry.translate(0, FRAME_H / 2 - FEET_UP, 0)
    this.material = new THREE.MeshBasicMaterial({ alphaTest: 0.5 })
    this.material.onBeforeCompile = shader => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aCell;')
        .replace(
          '#include <uv_vertex>',
          `vUv = vec2((mod(aCell, ${COLS}.0) + uv.x) * ${(1 / COLS).toFixed(8)}, (floor(aCell / ${COLS}.0) + uv.y) * ${(CELL_H / SHEET).toFixed(8)});`
        )
    }
    this.material.customProgramCacheKey = () => 'avatar-card'
    this.lens.position.set(0, 0, 10)
    this.lens.lookAt(0, 0, 0)
    this.studio.matrixAutoUpdate = false
    this.studio.add(new THREE.AmbientLight(0xffffff, BAKE_AMBIENT))
    const sun = new THREE.DirectionalLight(0xffffff, BAKE_SUN)
    // mostly from above, a little from in front and the left (each side is photographed in the same light):
    // a face turned to the camera about as bright as a dressed avatar's sides are on average in the sun
    sun.position.set(-0.25, 0.9, 0.35)
    this.studio.add(sun)
    this.studio.add(this.stage)
  }

  private watch(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    canvas.addEventListener('webglcontextlost', () => {
      this.lostContext = true
    })
    // the photographs went with the context: taken again
    canvas.addEventListener('webglcontextrestored', () => {
      this.lostContext = false
      for (const l of this.looks) if (l && l.state !== FAILED) l.state = QUEUED
      this.current = null
    })
  }

  /** a look (a player's equipped and proportions as sent, and whether the platform's kit is here) to wear: its id, -1 when the sheets are full */
  take(equipped: string, proportions: string, sdk: boolean): number {
    const key = `${sdk ? 1 : 0}|${equipped}|${proportions}`
    let look = this.byKey.get(key)
    if (!look) {
      const id = this.freeSlot()
      if (id < 0) return -1
      const old = this.looks[id]
      if (old) this.byKey.delete(old.key)
      const sheet = Math.floor(id / LOOKS_PER_SHEET)
      look = { key, equipped: parse(equipped), proportions: parse(proportions), sheet, slot: id % LOOKS_PER_SHEET, refs: 0, state: QUEUED, at: 0, top: 0 }
      this.sheet(sheet)
      this.looks[id] = look
      this.byKey.set(key, look)
    }
    if (look.state === FAILED && performance.now() - look.at > RETRY_MS) look.state = QUEUED
    look.refs++
    return look.sheet * LOOKS_PER_SHEET + look.slot
  }

  release(id: number) {
    const look = this.looks[id]
    if (look && look.refs > 0 && --look.refs === 0) look.at = performance.now()
  }

  /** its photographs are taken */
  ready(id: number) {
    return this.looks[id]?.state === READY
  }

  /** how high a look's top is over the feet (blocks; 0 unknown): a name tag goes above it */
  top(id: number) {
    return this.looks[id]?.top ?? 0
  }

  /** before the players are placed (every frame): the world's light on the cards */
  begin(light: number) {
    for (let i = 0; i < this.sheets.length; i++) this.sheets[i].count = 0
    this.material.color.setScalar(Math.min(1.25, Math.max(0.15, light / BAKE_LIGHT)))
  }

  /**
   * A player wearing look `id` (ready) at feet (x, y, z) facing ry, seen from (cx, cz): the picture of
   * that side, stepping through the strides (`phase`, radians) while walking at `speed`, squashed by
   * `squash` (a sneak), red when hurt
   */
  add(id: number, x: number, y: number, z: number, ry: number, cx: number, cz: number, speed: number, phase: number, squash: number, hurt: boolean) {
    const look = this.looks[id]
    const sheet = look && this.sheets[look.sheet]
    if (!sheet || sheet.count >= MAX_CARDS) return
    const face = Math.atan2(cx - x, cz - z)
    // the side of them we see: where the camera is, turned into their own axes
    let rel = (face - ry) % TWO_PI
    if (rel < 0) rel += TWO_PI
    const side = Math.round(rel / (TWO_PI / DIRS)) % DIRS
    const step = speed < WALKING ? 0 : Math.sin(phase)
    const pose = step > STEP_SHOWN ? 1 : step < -STEP_SHOWN ? 2 : 0
    const k = sheet.count++
    dummy.position.set(x, y, z)
    dummy.rotation.set(0, face, 0)
    dummy.scale.set(1, squash, 1)
    dummy.updateMatrix()
    sheet.mesh.setMatrixAt(k, dummy.matrix)
    sheet.mesh.setColorAt(k, hurt ? HURT : WHITE)
    ;(sheet.cell.array as Float32Array)[k] = look.slot * PER_LOOK + pose * DIRS + side
  }

  /** after the players are placed: the sheets' cards to the GPU (a sheet with none is not drawn) */
  end() {
    for (const s of this.sheets) {
      const n = s.count
      s.mesh.count = n
      s.mesh.visible = n > 0
      if (!n) continue
      s.mesh.instanceMatrix.needsUpdate = true
      if (s.mesh.instanceColor) s.mesh.instanceColor.needsUpdate = true
      s.cell.needsUpdate = true
    }
  }

  /**
   * Every frame, before the frame is drawn: the next look's photographs, a step at a time (dress it, wait
   * for it to be on, then one pose a frame from the 8 sides)
   */
  shoot(renderer: THREE.WebGLRenderer, now: number) {
    if (!this.canvas) this.watch(renderer.domElement)
    if (this.lostContext) return
    if (!this.current) {
      let next: Look | null = null
      for (let i = 0; i < this.looks.length && !next; i++) {
        const l = this.looks[i]
        if (l && l.state === QUEUED && l.refs > 0) next = l
      }
      if (!next) {
        // nothing to photograph for a while: the off-screen avatar is let go
        if (this.model && now - this.idleSince > IDLE_MS) {
          this.model.dispose()
          this.model = null
        }
        return
      }
      this.current = next
      next.state = DRESSING
      this.since = now
      this.lastState = -2
      this.stateSince = now
      this.pose = 0
      this.model ??= new RemoteAvatar(this.stage)
      this.model.setLook(next.equipped, next.proportions)
    }
    const look = this.current
    const model = this.model!
    // nobody wears it any more (left, changed their look): not photographed
    if (look.refs <= 0 || this.byKey.get(look.key) !== look) {
      if (look.state !== READY) look.state = QUEUED
      this.done(now)
      return
    }
    if (look.state === DRESSING) {
      model.update(now, false)
      const st = model.dressState()
      if (st !== this.lastState) {
        this.lastState = st
        this.stateSince = now
      }
      const waited = now - this.since
      const on = st >= 0 && now - this.stateSince >= STEADY_MS && waited >= WAIT_MIN_MS
      if (!on && waited < WAIT_MAX_MS) return
      // never dressed (no rig: player.glb blocked): the plain stand-in stays, tried again later
      if (!model.model) {
        look.state = FAILED
        look.at = now
        this.done(now)
        return
      }
      look.state = SHOOTING
      this.sheet(look.sheet)
      return
    }
    if (look.state === SHOOTING) {
      model.update(now, false)
      model.poseStill(this.pose === 0 ? 0 : this.pose === 1 ? STRIDE : -STRIDE)
      this.photograph(renderer, look, this.pose)
      if (++this.pose >= POSES) {
        // (measured now, not from a second ago: the look has only just settled)
        look.top = model.measureTop(now + 2000)
        look.state = READY
        this.done(now)
      }
    }
  }

  /** one pose of a look from all 8 sides, into its cells */
  private photograph(renderer: THREE.WebGLRenderer, look: Look, pose: number) {
    const target = this.sheets[look.sheet].target
    const before = renderer.getRenderTarget()
    renderer.getClearColor(clearColor)
    const alpha = renderer.getClearAlpha()
    renderer.setClearColor(0x000000, 0)
    target.scissorTest = true
    for (let side = 0; side < DIRS; side++) {
      const cell = look.slot * PER_LOOK + pose * DIRS + side
      const x = (cell % COLS) * CELL_W
      const y = Math.floor(cell / COLS) * CELL_H
      target.viewport.set(x, y, CELL_W, CELL_H)
      target.scissor.set(x, y, CELL_W, CELL_H)
      // the camera stays; the avatar turns (side n: seen from n x 45 degrees round from its front)
      this.stage.rotation.y = -side * (TWO_PI / DIRS)
      this.stage.updateMatrixWorld(true)
      // a skeleton is worked out once a render frame (and the game counts its frames itself: main.ts): a
      // new one for each side, or all 8 would show the first side's turn
      renderer.info.render.frame++
      renderer.setRenderTarget(target)
      renderer.clear(true, true, false)
      renderer.render(this.studio, this.lens)
    }
    renderer.setRenderTarget(before)
    renderer.setClearColor(clearColor, alpha)
  }

  private done(now: number) {
    this.current = null
    this.idleSince = now
  }

  /**
   * an id for a new look: a free place in a sheet made already, else in a new sheet, else the place of the
   * look nobody has worn longest; -1 when every look is worn
   */
  private freeSlot() {
    let best = -1
    let bestAt = Infinity
    const made = this.sheets.length * LOOKS_PER_SHEET
    for (let id = 0; id < made; id++) {
      const l = this.looks[id]
      if (!l) return id
      if (l.refs === 0 && l !== this.current && l.at < bestAt) {
        bestAt = l.at
        best = id
      }
    }
    if (this.sheets.length < MAX_SHEETS) return made
    return best
  }

  /** sheet i (made when first needed) */
  private sheet(i: number) {
    let s = this.sheets[i]
    if (s) return s
    const target = new THREE.WebGLRenderTarget(SHEET, SHEET, { magFilter: THREE.NearestFilter, minFilter: THREE.LinearFilter, generateMipmaps: false, depthBuffer: true, stencilBuffer: false })
    const mat = this.material.clone()
    mat.map = target.texture
    mat.onBeforeCompile = this.material.onBeforeCompile
    mat.customProgramCacheKey = this.material.customProgramCacheKey
    // (all sheets follow the one light)
    mat.color = this.material.color
    const geo = this.geometry.clone()
    const cell = new THREE.InstancedBufferAttribute(new Float32Array(MAX_CARDS), 1)
    cell.setUsage(THREE.DynamicDrawUsage)
    geo.setAttribute('aCell', cell)
    const mesh = new THREE.InstancedMesh(geo, mat, MAX_CARDS)
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    for (let k = 0; k < MAX_CARDS; k++) mesh.setColorAt(k, WHITE)
    mesh.count = 0
    mesh.visible = false
    mesh.frustumCulled = false
    mesh.matrixAutoUpdate = false
    this.scene.add(mesh)
    s = { target, mesh, cell, count: 0 }
    this.sheets[i] = s
    return s
  }

  dispose() {
    this.model?.dispose()
    this.model = null
    for (const s of this.sheets) {
      this.scene.remove(s.mesh)
      s.mesh.geometry.dispose()
      ;(s.mesh.material as THREE.Material).dispose()
      s.mesh.dispose()
      s.target.dispose()
    }
    this.sheets = []
    this.looks.fill(null)
    this.byKey.clear()
    this.geometry.dispose()
    this.material.dispose()
  }
}
