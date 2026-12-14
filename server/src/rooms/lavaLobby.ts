/**
 * Lava Survival: the lobby island, built once when the room opens (its places are in sim/lava.ts).
 *
 * A round-edged patch of grass floating under the clouds, its dirt and stone underside tapering to a
 * point; trees, bushes, boulders, flowers and tufts of grass on it, and a clear middle where players
 * wait. A log arch on its east edge ("BUILD ZONE" on its board) opens onto a fenced plank bridge that
 * leads to the build zone: a flat, fenced square of grass with its own arch ("BACK TO LOBBY") where the
 * bridge ends. Players waiting for the round get free blocks there (rooms/lavaMatch.ts); what they build
 * is cleared each round (clearZone).
 *
 * All of it is ordinary blocks: edits in the world, sent with the chunks like any other (about 8,000,
 * some 25 KB once). A Lava Survival world saves no land, so the lobby is built again when the room opens.
 */
import { B } from '../sim/blocks.ts'
import { KIND_CODE, shapeVariant } from '../sim/shapes.ts'
import { ARCH_X, LOBBY_Y, ZONE_HALF, ZONE_TOP, ZONE_X0, ZONE_X1 } from '../sim/lava.ts'

/** how the lobby is put into the world, a block at a time */
export type LobbyBuilder = {
  put(x: number, y: number, z: number, id: number): void
}

/** the same "random" number (0..1) for a cell every time */
const hash = (x: number, z: number, k: number) => {
  let h = Math.imul(x, 374761393) ^ Math.imul(z, 668265263) ^ Math.imul(k + 1, 1442695041)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** the island's edge: how far it reaches from its middle at angle a (about 11.5 to 18.5 blocks) */
const edgeAt = (a: number) => 15 + 2 * Math.sin(3 * a) + 1.5 * Math.sin(5 * a + 1)
/** players wait in the middle: nothing stands there */
const CLEAR_MIDDLE = 6
const FLOWERS = [B.rose, B.marigold, B.buttercup, B.clover, B.bluebell, B.lavender, B.daisy, B.foxglove]

/** build the lobby island, its bridge and the build zone round the island's middle (lx, lz) */
export const buildLobby = (lx: number, lz: number, b: LobbyBuilder) => {
  const y = LOBBY_Y
  const fence = shapeVariant('oak_fence', KIND_CODE.fence, 0, false)
  // cells something stands on (no flower there)
  const taken = new Set<number>()
  const cell = (dx: number, dz: number) => (dx + 64) * 256 + (dz + 64)
  const onIsland = (dx: number, dz: number, margin: number) => Math.hypot(dx, dz) <= edgeAt(Math.atan2(dz, dx)) - margin
  // the way from the arch to the bridge: always ground, never decorated
  const onPath = (dx: number, dz: number) => dx >= 0 && dx <= ARCH_X + 2 && Math.abs(dz) <= 3

  // ---- the island: grass, two of dirt, then stone down to a point (deepest in the middle)
  for (let dx = -20; dx <= 20; dx++)
    for (let dz = -20; dz <= 20; dz++) {
      const d = Math.hypot(dx, dz)
      const r = edgeAt(Math.atan2(dz, dx))
      if (d > r && !(onPath(dx, dz) && dx <= ARCH_X + 1 && Math.abs(dz) <= 2)) continue
      const u = Math.min(1, d / r)
      const depth = 3 + Math.round(11 * Math.pow(1 - u, 1.4) + hash(dx, dz, 1) * 2)
      const x = lx + dx
      const z = lz + dz
      b.put(x, y, z, B.grass_block)
      b.put(x, y - 1, z, B.dirt)
      b.put(x, y - 2, z, u > 0.85 && hash(dx, dz, 2) < 0.5 ? B.stone : B.dirt)
      for (let k = 3; k <= depth; k++) b.put(x, y - k, z, k > depth - 2 && hash(dx, dz, k) < 0.3 ? B.cobblestone : B.stone)
    }

  // ---- what stands on it (each only where it fits on the island, clear of the middle and the path)
  const fits = (dx: number, dz: number, w: number, l: number, margin: number) => {
    for (let ax = 0; ax < w; ax++)
      for (let az = 0; az < l; az++) {
        const cx = dx + ax
        const cz = dz + az
        if (!onIsland(cx, cz, margin) || Math.hypot(cx, cz) < CLEAR_MIDDLE || onPath(cx, cz) || taken.has(cell(cx, cz))) return false
      }
    return true
  }
  const take = (dx: number, dz: number, w: number, l: number) => {
    for (let ax = 0; ax < w; ax++) for (let az = 0; az < l; az++) taken.add(cell(dx + ax, dz + az))
  }
  const tree = (dx: number, dz: number, h: number) => {
    if (!fits(dx - 2, dz - 2, 5, 5, 1)) return
    take(dx - 2, dz - 2, 5, 5)
    const x = lx + dx
    const z = lz + dz
    for (let k = 1; k <= h; k++) b.put(x, y + k, z, B.oak_log)
    // the crown: two wide layers round the trunk's top, a narrower one over it, a cap
    for (let ly = h - 1; ly <= h + 2; ly++) {
      const rr = ly <= h ? 2 : 1
      for (let ax = -rr; ax <= rr; ax++)
        for (let az = -rr; az <= rr; az++) {
          if (ax === 0 && az === 0 && ly <= h) continue
          const corner = Math.abs(ax) === rr && Math.abs(az) === rr
          if (corner && (ly === h + 2 || hash(dx + ax, dz + az, ly) < 0.5)) continue
          b.put(x + ax, y + ly, z + az, B.oak_leaves)
        }
    }
  }
  const bush = (dx: number, dz: number, w: number, l: number, h: number) => {
    if (!fits(dx, dz, w, l, 1)) return
    take(dx, dz, w, l)
    for (let ax = 0; ax < w; ax++)
      for (let az = 0; az < l; az++) for (let k = 1; k <= h; k++) if (k === 1 || hash(dx + ax, dz + az, k) < 0.6) b.put(lx + dx + ax, y + k, lz + dz + az, B.oak_leaves)
  }
  const boulder = (dx: number, dz: number, w: number, l: number) => {
    if (!fits(dx, dz, w, l, 1)) return
    take(dx, dz, w, l)
    for (let ax = 0; ax < w; ax++)
      for (let az = 0; az < l; az++) {
        const r = hash(dx + ax, dz + az, 5)
        b.put(lx + dx + ax, y + 1, lz + dz + az, r < 0.35 ? B.mossy_cobblestone : r < 0.7 ? B.cobblestone : B.stone)
        if (hash(dx + ax, dz + az, 6) < 0.4) b.put(lx + dx + ax, y + 2, lz + dz + az, r < 0.5 ? B.stone : B.mossy_cobblestone)
      }
  }
  // (hand placed where the island is wide enough: each one fits as it is, see `fits`)
  tree(-8, -6, 5)
  tree(-5, 8, 4)
  tree(4, -11, 4)
  bush(7, 7, 2, 2, 2)
  bush(-12, 1, 2, 2, 1)
  bush(-2, -9, 2, 1, 1)
  bush(2, 10, 1, 2, 1)
  bush(8, -4, 1, 1, 1)
  boulder(9, 5, 2, 2)
  boulder(-11, -3, 2, 1)
  boulder(-2, 10, 2, 1)
  boulder(6, -8, 1, 1)
  // flowers and tufts of grass (walked through)
  for (let dx = -20; dx <= 20; dx++)
    for (let dz = -20; dz <= 20; dz++) {
      if (!onIsland(dx, dz, 1) || onPath(dx, dz) || taken.has(cell(dx, dz))) continue
      const r = hash(dx, dz, 7)
      if (r < 0.05) b.put(lx + dx, y + 1, lz + dz, FLOWERS[Math.floor(hash(dx, dz, 8) * FLOWERS.length)])
      else if (r < 0.17) b.put(lx + dx, y + 1, lz + dz, B.short_grass)
    }

  // ---- the bridge: planks from the island's arch to the build zone's, a fence along each side
  for (let x = lx + ARCH_X; x <= lx + ZONE_X0; x++)
    for (let dz = -2; dz <= 2; dz++) {
      b.put(x, y, lz + dz, B.oak_planks)
      if (Math.abs(dz) === 2 && x > lx + ARCH_X && x < lx + ZONE_X0) b.put(x, y + 1, lz + dz, fence)
    }

  // ---- the build zone: flat grass, a shallower underside, a fence round it (the arch in its west side)
  const mid = (ZONE_X0 + ZONE_X1) / 2
  for (let dx = ZONE_X0; dx <= ZONE_X1; dx++)
    for (let dz = -ZONE_HALF; dz <= ZONE_HALF; dz++) {
      const x = lx + dx
      const z = lz + dz
      const u = Math.max(Math.abs(dx - mid), Math.abs(dz)) / (ZONE_HALF + 0.5)
      const depth = 3 + Math.round(6 * Math.pow(1 - u, 1.2) + hash(dx, dz, 3) * 1.5)
      const underArch = dx === ZONE_X0 && Math.abs(dz) <= 2
      if (!underArch) b.put(x, y, z, B.grass_block)
      b.put(x, y - 1, z, B.dirt)
      b.put(x, y - 2, z, B.dirt)
      for (let k = 3; k <= depth; k++) b.put(x, y - k, z, B.stone)
      const rim = dx === ZONE_X0 || dx === ZONE_X1 || Math.abs(dz) === ZONE_HALF
      if (rim && !underArch) b.put(x, y + 1, z, fence)
    }

  // ---- the arches: two log posts and a plank beam (the browser puts its name boards on the beams:
  // client/src/lava/index.ts, big enough to read from the island's middle, unlike a sign)
  const arch = (dx: number) => {
    for (const s of [-2, 2]) for (let k = 1; k <= 4; k++) b.put(lx + dx, y + k, lz + s, B.oak_log)
    for (let s = -3; s <= 3; s++) b.put(lx + dx, y + 5, lz + s, B.oak_planks)
  }
  arch(ARCH_X)
  arch(ZONE_X0)
}

/** clear what players built in the build zone (back to its bare floor); returns how many blocks went */
export const clearZone = (lx: number, lz: number, get: (x: number, y: number, z: number) => number, put: (x: number, y: number, z: number, id: number) => void) => {
  let n = 0
  for (let x = lx + ZONE_X0 + 2; x < lx + ZONE_X1; x++)
    for (let z = lz - ZONE_HALF + 1; z < lz + ZONE_HALF; z++)
      for (let y = LOBBY_Y + 1; y <= LOBBY_Y + ZONE_TOP; y++)
        if (get(x, y, z) !== B.air) {
          put(x, y, z, B.air)
          n++
        }
  return n
}
