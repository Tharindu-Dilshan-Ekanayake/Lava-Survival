/**
 * Other players drawn without a dressed rig (beyond the dressed few, a slow phone, or before the
 * platform's avatar kit or player.glb has loaded) are not plain boxes: they are the same six boxes as
 * the dressed avatar (player.glb's shape and its skin layout), each in their own skin, walking and
 * looking up and down in the vertex shader (the mobs' walk: mobs/models.ts addWalk). All of them
 * together are ONE instanced draw call, 72 triangles each.
 *
 * Skins: an atlas of 40 cells (8 x 5 of 64 x 64 = 512 x 320, 640 KB on the GPU). Cell 0 is a built-in
 * skin painted here (original): shown until a player's own skin has loaded, and whenever it cannot
 * (offline, a blocked CDN). The dressed rig uses the same sources in the same order (rigSkin).
 */
import * as THREE from 'three'
import { addWalk, skinTexture } from '../mobs/models'
import { avatarCdn } from '../bloxity/env'

/** player.glb is 6.4 units tall with its feet at 0; the game's player is 1.8 (bloxity/avatar.ts RIG_SCALE) */
const RIG = 1.8 / 6.4
const SKIN = 64
const COLS = 8
const ROWS = 5
const ATLAS_W = SKIN * COLS
const ATLAS_H = SKIN * ROWS
const CELLS = COLS * ROWS

/**
 * One face's skin rectangle (pixels, v down): the axis u runs along and its u at that axis' min and
 * max end of the box, the same for v. Read from player.glb's own UVs (every vertex checked).
 */
type Face = [number, number, number, number, number, number]
type Part = {
  /** min x, y, z, max x, y, z (rig units) */
  box: [number, number, number, number, number, number]
  /** faces in three's order: +x, -x, +y, -y, +z, -z (the model faces +z; its left is +x) */
  faces: Face[]
  /** walking: radians at a full stride (the sign sets the phase) about the hinge (rig units) */
  swing?: number
  hinge?: [number, number, number]
  /** the head: turns about the neck to look up and down */
  head?: boolean
}

const PARTS: Part[] = [
  { box: [-0.8, 4.8, -0.8, 0.8, 6.4, 0.8], head: true, faces: [[2, 29, 21, 1, 28, 20], [2, 11, 19, 1, 28, 20], [0, 1, 9, 2, 12, 20], [0, 1, 9, 2, 36, 28], [0, 1, 9, 1, 28, 20], [0, 1, 9, 1, 4, 12]] },
  { box: [-1.4, 2.4, -0.8, 1.4, 4.8, 0.8], faces: [[2, 61, 53, 1, 41, 29], [2, 31, 39, 1, 41, 29], [0, 39, 53, 2, 21, 29], [0, 39, 53, 2, 49, 41], [0, 39, 53, 1, 41, 29], [0, 31, 17, 1, 41, 29]] },
  // the arms swing from the shoulders against the legs (the dressed rig's walk: 0.75 legs, 0.8 of it arms)
  { box: [1.4, 2.4, -0.8, 2.6, 4.8, 0.8], swing: 0.6, hinge: [2.0, 4.4, 0], faces: [[2, 17, 10, 1, 19, 7], [2, 23, 30, 1, 19, 7], [0, 30, 36, 2, 0, 7], [0, 30, 36, 2, 26, 19], [0, 30, 36, 1, 19, 7], [0, 23, 17, 1, 19, 7]] },
  { box: [-2.6, 2.4, -0.8, -1.4, 4.8, 0.8], swing: -0.6, hinge: [-2.0, 4.4, 0], faces: [[2, 44, 37, 1, 20, 8], [2, 50, 57, 1, 20, 8], [0, 57, 63, 2, 1, 8], [0, 57, 63, 2, 27, 20], [0, 57, 63, 1, 20, 8], [0, 50, 44, 1, 20, 8]] },
  { box: [0, 0, -0.8, 1.4, 2.4, 0.8], swing: -0.75, hinge: [0.7, 2.4, 0], faces: [[2, 15, 7, 1, 63, 51], [2, 22, 30, 1, 63, 51], [0, 21, 28, 2, 42, 50], [0, 12, 19, 2, 50, 42], [0, 3, 10, 1, 50, 38], [0, 22, 15, 1, 63, 51]] },
  { box: [-1.4, 0, -0.8, 0, 2.4, 0.8], swing: 0.75, hinge: [-0.7, 2.4, 0], faces: [[2, 40, 32, 1, 63, 51], [2, 47, 55, 1, 63, 51], [0, 55, 62, 2, 43, 51], [0, 30, 37, 2, 50, 42], [0, 55, 62, 1, 63, 51], [0, 47, 40, 1, 63, 51]] }
]
const HEAD = 0
const TORSO = 1
const ARM_L = 2
const ARM_R = 3

/** each face: its normal's axis and side, and the axes its corners go along (counter-clockwise seen from outside) */
const FACE_AXES = [
  [0, 1, 1, 2],
  [0, -1, 2, 1],
  [1, 1, 2, 0],
  [1, -1, 0, 2],
  [2, 1, 0, 1],
  [2, -1, 1, 0]
]
const CORNERS = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1]
]

/**
 * The six boxes as one geometry (game units, feet at 0, facing +z), UVs in the atlas' first cell, with
 * the walk's attributes: aSwing / aHinge per arm and leg, aHead for the head (the instance's aWalk
 * carries the stride, the skin cell and the look's pitch: network/remotePlayers.ts).
 */
export const buildPlayerGeometry = () => {
  const n = PARTS.length * 24
  const pos = new Float32Array(n * 3)
  const nor = new Float32Array(n * 3)
  const uv = new Float32Array(n * 2)
  const swing = new Float32Array(n)
  const hinge = new Float32Array(n * 4)
  const head = new Float32Array(n * 4)
  const right = new Float32Array(n)
  const index: number[] = []
  const end = [0, 0, 0]
  let v = 0
  for (const part of PARTS) {
    // the arms' own moves: the right arm 1, the left -1 (aAct.x, aAct.y)
    const isRight = part === PARTS[ARM_R] ? 1 : part === PARTS[ARM_L] ? -1 : 0
    for (let f = 0; f < 6; f++) {
      const [na, sign, t1, t2] = FACE_AXES[f]
      const [ua, u0, u1, va, v0, v1] = part.faces[f]
      for (const [c1, c2] of CORNERS) {
        // which end of the box along each axis (0 min, 1 max)
        end[na] = sign > 0 ? 1 : 0
        end[t1] = c1
        end[t2] = c2
        for (let k = 0; k < 3; k++) pos[v * 3 + k] = part.box[k + end[k] * 3] * RIG
        nor[v * 3 + na] = sign
        uv[v * 2] = (end[ua] ? u1 : u0) / ATLAS_W
        uv[v * 2 + 1] = (end[va] ? v1 : v0) / ATLAS_H
        swing[v] = part.swing ?? 0
        right[v] = isRight
        if (part.hinge) hinge.set([part.hinge[0] * RIG, part.hinge[1] * RIG, part.hinge[2] * RIG, 0], v * 4)
        // the neck: the bottom middle of the head (no drop, no push forward: w = 1)
        if (part.head) head.set([0, part.box[1] * RIG, 0, 1], v * 4)
        v++
      }
      const s = v - 4
      index.push(s, s + 1, s + 2, s, s + 2, s + 3)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  geo.setAttribute('aSwing', new THREE.BufferAttribute(swing, 1))
  geo.setAttribute('aHinge', new THREE.BufferAttribute(hinge, 4))
  geo.setAttribute('aHead', new THREE.BufferAttribute(head, 4))
  geo.setAttribute('aRight', new THREE.BufferAttribute(right, 1))
  geo.setIndex(index)
  return geo
}

/** the right arm's hinge, the fist below it and where a held item sits (game units, the stand-in's axes: network/remotePlayers.ts) */
export const RIGHT_HINGE = PARTS[ARM_R].hinge!.map(n => n * RIG) as [number, number, number]
/** the left arm's hinge (what the off hand holds: a shield) */
export const LEFT_HINGE = PARTS[ARM_L].hinge!.map(n => n * RIG) as [number, number, number]

/**
 * The body's six boxes (game units, feet at 0, facing +z): min x, y, z, max x, y, z for each part in
 * PARTS' order (head, torso, arms, legs). A body that falls apart (particles shatter) starts in them.
 */
export const PART_BOXES = new Float32Array(PARTS.flatMap(p => p.box.map(n => n * RIG)))
/** colours sampled from each part of a skin (particles shatter: the pieces are the body's own colours) */
export const PALETTE_PER_PART = 6
/** a skin's palette: 6 parts x 6 colours, r g b from 0 to 1 */
const PALETTE = PARTS.length * PALETTE_PER_PART * 3
/** where each sample is taken: the face (front twice, the sides, the back, the top) and where across it */
const SAMPLE_FACE = [4, 4, 0, 1, 5, 2]
const SAMPLE_U = [0.3, 0.7, 0.5, 0.5, 0.4, 0.6]
const SAMPLE_V = [0.3, 0.7, 0.4, 0.6, 0.5, 0.5]

/**
 * A 64 x 64 skin's (RGBA pixels) palette into out at `at`: a see-through pixel (an overlay layer left
 * empty) keeps what `fallback` has there (the built-in skin's colour), so a palette is never black
 */
const samplePalette = (d: Uint8ClampedArray, out: Float32Array, at: number, fallback: Float32Array | null) => {
  let k = at
  for (const part of PARTS) {
    for (let j = 0; j < PALETTE_PER_PART; j++, k += 3) {
      const [, u0, u1, , v0, v1] = part.faces[SAMPLE_FACE[j]]
      const px = Math.min(SKIN - 1, Math.floor(Math.min(u0, u1) + Math.abs(u1 - u0) * SAMPLE_U[j]))
      const py = Math.min(SKIN - 1, Math.floor(Math.min(v0, v1) + Math.abs(v1 - v0) * SAMPLE_V[j]))
      const i = (py * SKIN + px) * 4
      if (d[i + 3] >= 128) {
        out[k] = d[i] / 255
        out[k + 1] = d[i + 1] / 255
        out[k + 2] = d[i + 2] / 255
      } else if (fallback) {
        const f = k - at
        out[k] = fallback[f]
        out[k + 1] = fallback[f + 1]
        out[k + 2] = fallback[f + 2]
      }
    }
  }
}

/**
 * The stand-ins' material: the mobs' walk (mobs/models.ts addWalk) on the skin atlas, and each arm's
 * own move on top (aAct per instance, radians, forwards < 0: x the right arm's, holding something, a blow,
 * mining, a bow drawn; y the left's, a shield held or held up), as the dressed rig's. Its own program
 * (player-walk): the mobs' have no arm move.
 */
export const playerMaterial = (atlas: THREE.Texture) => {
  const m = new THREE.MeshLambertMaterial({ map: atlas, alphaTest: 0.5, side: THREE.DoubleSide })
  addWalk(m)
  const walk = m.onBeforeCompile
  m.onBeforeCompile = (shader, renderer) => {
    walk.call(m, shader, renderer)
    shader.vertexShader = shader.vertexShader
      .replace('attribute vec4 aWalk;', 'attribute vec4 aWalk;\nattribute float aRight;\nattribute vec2 aAct;')
      .replace(
        'if (aHead.w > 0.5',
        `float armMove = aRight > 0.5 ? aAct.x : aRight < -0.5 ? aAct.y : 0.0;
if (armMove != 0.0) {
  float rc = cos(armMove);
  float rs = sin(armMove);
  vec3 r = transformed - aHinge.xyz;
  transformed = aHinge.xyz + vec3(r.x, r.y * rc - r.z * rs, r.y * rs + r.z * rc);
}
if (aHead.w > 0.5`
      )
    if (!shader.vertexShader.includes('armMove')) console.warn('[players] stand-in arm move not added (mobs/models.ts addWalk changed?)')
  }
  m.customProgramCacheKey = () => 'player-walk'
  return m
}

// ------------------------------------------------------------------ skins

const sdk = () => window.Legion?.SDK ?? null
const SAFE_ID = /^[\w-]{1,64}$/

/** the plain skin (no clothes over it) straight from the platform's CDN: needs no SDK */
const plainSkinUrl = (eq: LegionEquipped) => {
  const id = eq.skinId == null ? '' : String(eq.skinId)
  return `${avatarCdn()}/skins/${SAFE_ID.test(id) && id !== '-1' ? id : '0'}.png`
}

/** where a player's skin comes from, best first: the platform's composed look (skin, clothes, face), the plain skin */
export const skinUrls = (eq: LegionEquipped): string[] => {
  const plain = plainSkinUrl(eq)
  let composed = ''
  try {
    composed = sdk()?.avatar?.getSkinTextureUrlFor?.(eq) || ''
  } catch {
    composed = ''
  }
  return composed && composed !== plain ? [composed, plain] : [plain]
}

/** the first of `urls` that loads; null if none does (CORS: skins go into a canvas and a WebGL texture) */
const loadFirst = (urls: string[], done: (img: HTMLImageElement | null) => void, i = 0) => {
  if (i >= urls.length) {
    done(null)
    return
  }
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.onload = () => done(img)
  img.onerror = () => loadFirst(urls, done, i + 1)
  img.src = urls[i]
}

type RGB = [number, number, number]
const HAIR: RGB = [0x3d, 0x29, 0x1c]
const HAIR_HI: RGB = [0x55, 0x3a, 0x27]
const SKIN_C: RGB = [0xd9, 0xa8, 0x7e]
const SKIN_SH: RGB = [0xc2, 0x8f, 0x69]
const EYE_W: RGB = [0xf3, 0xf0, 0xe8]
const EYE: RGB = [0x2b, 0x4c, 0x7e]
const MOUTH: RGB = [0x9a, 0x58, 0x48]
const SHIRT: RGB = [0x2b, 0x9a, 0x8c]
const SHIRT_DK: RGB = [0x22, 0x7d, 0x72]
const SHIRT_LT: RGB = [0xf0, 0xc0, 0x4a]
const PANTS: RGB = [0x35, 0x47, 0x69]
const PANTS_DK: RGB = [0x2b, 0x39, 0x55]
const BELT: RGB = [0x4b, 0x34, 0x23]
const BUCKLE: RGB = [0xc8, 0xa0, 0x48]
const SHOE: RGB = [0x40, 0x40, 0x46]
const SOLE: RGB = [0x27, 0x27, 0x2b]

/**
 * The built-in skin's colour at a point of a part: x, y, z from 0 to 1 across its box (y up, z to the
 * front, x to its left), `f` the face. The front of the head is an 8 x 8 face.
 */
const builtinColor = (part: number, f: number, x: number, y: number, z: number): RGB => {
  const row = Math.min(7, Math.floor((1 - y) * 8))
  const col = Math.min(7, Math.floor(x * 8))
  if (part === HEAD) {
    if (f === 2) return (row + col) % 3 ? HAIR : HAIR_HI
    if (f === 3) return SKIN_SH
    if (f === 5) return y < 0.13 ? HAIR_HI : HAIR
    if (f === 4) {
      if (row === 0) return HAIR
      // a fringe swept to one side, the sides down past the eyes
      if (row === 1) return col === 5 || col === 6 ? SKIN_C : HAIR
      if (col === 0 || col === 7) return row <= 3 ? HAIR : SKIN_C
      if (row === 3) return col === 1 || col === 6 ? EYE_W : col === 2 || col === 5 ? EYE : SKIN_C
      if (row === 4 && (col === 3 || col === 4)) return SKIN_SH
      if (row === 5 && (col === 3 || col === 4)) return MOUTH
      return SKIN_C
    }
    // the sides: hair over the top and the back, an ear
    if (y > 0.74 || (z < 0.4 && y > 0.2)) return HAIR
    if (z < 0.6 && y > 0.36 && y < 0.6) return SKIN_SH
    return SKIN_C
  }
  if (part === TORSO) {
    if (f === 3) return PANTS
    if (y < 1 / 12) return PANTS
    if (y < 2 / 12) return f === 4 && Math.abs(x - 0.5) < 0.08 ? BUCKLE : BELT
    if (y < 3 / 12) return SHIRT_DK
    // an open collar at the front, a band across the chest and the sleeves
    if (f === 4 && y > 11 / 12 && Math.abs(x - 0.5) < 0.16) return SKIN_C
    if (f === 4 && y > 10 / 12 && Math.abs(x - 0.5) < 0.08) return SKIN_C
    if (f !== 2 && y > 0.5 && y < 7 / 12) return SHIRT_LT
    return SHIRT
  }
  if (part === ARM_L || part === ARM_R) {
    if (f === 2) return SHIRT
    if (f === 3) return SKIN_SH
    if (y > 0.5 && y < 7 / 12) return SHIRT_LT
    if (y > 0.5) return SHIRT
    if (y > 0.43) return SHIRT_DK
    return y < 0.09 ? SKIN_SH : SKIN_C
  }
  // legs
  if (f === 2) return PANTS
  if (f === 3) return SOLE
  if (y < 1 / 12) return SOLE
  if (y < 2 / 12) return SHOE
  if (y < 3 / 12) return PANTS_DK
  return PANTS
}

/** the built-in skin (64 x 64, in player.glb's layout): painted once, by where each pixel is on the body */
let builtin: HTMLCanvasElement | null = null
export const builtinSkin = () => {
  if (builtin) return builtin
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SKIN
  const ctx = canvas.getContext('2d')
  if (!ctx) return (builtin = canvas)
  const img = ctx.createImageData(SKIN, SKIN)
  const d = img.data
  const at = [0, 0, 0]
  PARTS.forEach((part, p) => {
    for (let f = 0; f < 6; f++) {
      const [na, sign] = FACE_AXES[f]
      const [ua, u0, u1, va, v0, v1] = part.faces[f]
      at[na] = sign > 0 ? 1 : 0
      for (let py = Math.min(v0, v1); py < Math.max(v0, v1); py++) {
        for (let px = Math.min(u0, u1); px < Math.max(u0, u1); px++) {
          at[ua] = (px + 0.5 - u0) / (u1 - u0)
          at[va] = (py + 0.5 - v0) / (v1 - v0)
          const c = builtinColor(p, f, at[0], at[1], at[2])
          // a little grain, the same every time
          const g = 1 + ((((px * 73856093) ^ (py * 19349663)) >>> 0) % 100 - 50) * 0.0012
          const k = (py * SKIN + px) * 4
          d[k] = Math.min(255, c[0] * g)
          d[k + 1] = Math.min(255, c[1] * g)
          d[k + 2] = Math.min(255, c[2] * g)
          d[k + 3] = 255
        }
      }
    }
  })
  ctx.putImageData(img, 0, 0)
  return (builtin = canvas)
}

/** the dressed rig's skin textures by source (the built-in skin until theirs loads; a few dozen at most) */
const rigSkins = new Map<string, THREE.Texture>()
const RIG_SKINS_MAX = 32

/**
 * A player's skin for the dressed rig (bloxity/avatar.ts): the composed look, else their plain skin,
 * else the built-in one, which it shows until theirs has loaded (never blank, never black).
 */
export const rigSkin = (eq: LegionEquipped) => {
  const urls = skinUrls(eq)
  const key = urls.join(' ')
  const hit = rigSkins.get(key)
  if (hit) {
    rigSkins.delete(key)
    rigSkins.set(key, hit)
    return hit
  }
  const tex = skinTexture(builtinSkin())
  rigSkins.set(key, tex)
  loadFirst(urls, img => {
    if (!img) return
    tex.image = img
    tex.needsUpdate = true
  })
  if (rigSkins.size > RIG_SKINS_MAX) {
    const oldest = rigSkins.keys().next().value as string
    // (one still worn is sent to the GPU again when next drawn)
    rigSkins.get(oldest)?.dispose()
    rigSkins.delete(oldest)
  }
  return tex
}

const LOADING = 0
const DRAWN = 1
const READY = 2
const FAILED = 3
/** new skins go to the GPU at most this often (ms; the whole atlas is sent) */
const UPLOAD_EVERY = 250

type Cell = { key: string; refs: number; state: number; freedAt: number }

/** the stand-ins' skins: one cell per skin worn, shared by everyone wearing it */
export class SkinAtlas {
  readonly texture: THREE.CanvasTexture
  private ctx: CanvasRenderingContext2D | null
  private cells: Cell[] = []
  private byKey = new Map<string, number>()
  private drawn = false
  private sentAt = -1e9
  /** each cell's palette (PALETTE numbers a cell; the built-in skin's in cell 0): what its body falls apart in */
  readonly palettes = new Float32Array(CELLS * PALETTE)

  constructor() {
    const canvas = document.createElement('canvas')
    canvas.width = ATLAS_W
    canvas.height = ATLAS_H
    this.ctx = canvas.getContext('2d')
    if (this.ctx) {
      this.ctx.imageSmoothingEnabled = false
      this.ctx.drawImage(builtinSkin(), 0, 0)
    }
    const own = builtinSkin().getContext('2d')
    if (own) samplePalette(own.getImageData(0, 0, SKIN, SKIN).data, this.palettes, 0, null)
    for (let i = 0; i < CELLS; i++) this.cells.push({ key: '', refs: 0, state: i === 0 ? READY : FAILED, freedAt: 0 })
    this.texture = skinTexture(canvas)
  }

  /** a cell for this skin (loading it if new), counted until released; 0 (the built-in skin) when full */
  take(urls: string[]): number {
    const key = urls.join(' ')
    let i = this.byKey.get(key)
    // one that could not load, no longer worn: try again
    if (i !== undefined && this.cells[i].state === FAILED && this.cells[i].refs === 0) {
      this.byKey.delete(key)
      this.cells[i].key = ''
      i = undefined
    }
    if (i === undefined) {
      i = this.free()
      if (i === 0 || !this.ctx) return 0
      const cell = this.cells[i]
      if (cell.key) this.byKey.delete(cell.key)
      cell.key = key
      cell.state = LOADING
      this.byKey.set(key, i)
      const at = i
      loadFirst(urls, img => {
        const c = this.cells[at]
        if (c.key !== key || !this.ctx) return
        if (!img) {
          c.state = FAILED
          return
        }
        const x = (at % COLS) * SKIN
        const y = Math.floor(at / COLS) * SKIN
        this.ctx.clearRect(x, y, SKIN, SKIN)
        this.ctx.drawImage(img, x, y, SKIN, SKIN)
        // its colours, once (16 KB read back; a skin the canvas may not read keeps the built-in colours)
        const builtinPalette = this.palettes.subarray(0, PALETTE)
        try {
          samplePalette(this.ctx.getImageData(x, y, SKIN, SKIN).data, this.palettes, at * PALETTE, builtinPalette)
        } catch {
          this.palettes.copyWithin(at * PALETTE, 0, PALETTE)
        }
        c.state = DRAWN
        this.drawn = true
      })
    }
    this.cells[i].refs++
    return i
  }

  release(i: number) {
    const c = this.cells[i]
    if (i > 0 && c && c.refs > 0 && --c.refs === 0) c.freedAt = performance.now()
  }

  /** a cell nobody wears: one never used, else the one let go longest ago; 0 when all are worn */
  private free() {
    let best = 0
    let bestAt = Infinity
    for (let i = 1; i < CELLS; i++) {
      const c = this.cells[i]
      if (c.refs > 0) continue
      if (!c.key) return i
      if (c.freedAt < bestAt) {
        bestAt = c.freedAt
        best = i
      }
    }
    return best
  }

  /**
   * What a stand-in's instance carries for its skin (the shader's aWalk.z: the column as a fraction,
   * twice the row above it): the built-in skin until theirs is on the GPU.
   */
  cell(i: number) {
    return this.cells[i]?.state === READY ? 2 * Math.floor(i / COLS) + (i % COLS) / COLS : 0
  }

  /** where cell i's palette starts in `palettes` (the built-in skin's until theirs has loaded) */
  paletteAt(i: number) {
    const st = this.cells[i]?.state
    return i > 0 && (st === READY || st === DRAWN) ? i * PALETTE : 0
  }

  /** every frame: skins loaded since go to the GPU together (at most 4 times a second) */
  flush(now: number) {
    if (!this.drawn || now - this.sentAt < UPLOAD_EVERY) return
    this.drawn = false
    this.sentAt = now
    for (const c of this.cells) if (c.state === DRAWN) c.state = READY
    this.texture.needsUpdate = true
  }

  dispose() {
    this.texture.dispose()
  }
}
