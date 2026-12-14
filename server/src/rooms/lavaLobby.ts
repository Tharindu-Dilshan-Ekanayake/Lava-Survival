/**
 * Lava Survival: the lobby island, built once when the room opens (its places are in sim/lava.ts).
 *
 * The user, 2026-12-14: a lovely lobby with the classic blocky look. A round-edged island of grass
 * floating under the clouds, its dirt and stone underside specked with ores and hanging down in points.
 * In its middle players wait on a round plaza of stone bricks (weathered: mossy and cracked ones here and
 * there) round a fountain whose column carries a flame, with lamp posts, benches and a hedge round it.
 * Paths lead out of it: north to a well, south to a market stall under a striped awning, west to a pond
 * with reeds, east to the arch ("BUILD ZONE" on its board) and a lantern-lit plank bridge to the build
 * zone: a flat square of grass with a stone rim and a fence, its own arch ("BACK TO LOBBY"). Past the
 * pond, on a terrace at the west edge, the game's name in big blocks, facing the plaza (players come into
 * the lobby facing it: client ui lavaGo, main.ts). Oaks and birches round the edge,
 * flowers in the grass. Players waiting for the round get free blocks in the build zone
 * (rooms/lavaMatch.ts); what they build is cleared each round (clearZone).
 *
 * All of it is ordinary blocks: edits in the world, sent with the chunks like any other (about 17,000,
 * some 50 KB once). A Lava Survival world saves no land, so the lobby is built again when the room opens.
 */
import { B } from '../sim/blocks.ts'
import { colorId } from '../sim/content/building-templates.ts'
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

/** the island's edge: how far it reaches from its middle at angle a (about 17.5 to 21.5 blocks) */
const edgeAt = (a: number) => 19.5 + 1.2 * Math.sin(3 * a) + 0.9 * Math.sin(5 * a + 1)
/** the plaza, from its middle: the fountain's water, its rim, the paving, the cobblestone border */
const POOL = 2.5
const BASIN = 3.5
const PLAZA = 7.5
const BORDER = 8.5
/** the hedge round the plaza (a ring this far out), open where the paths go through */
const HEDGE_IN = 9.6
const HEDGE_OUT = 10.6
/** the places off the plaza, their middles: the well (north), the market stall (south), the pond (west) */
const WELL_Z = -14
const STALL_Z = 13
const POND_X = -13
/** the game's name: its letters' plane (west of the pond, facing east), its plinth's half length, the terrace's east edge */
const SIGN_X = -20
const SIGN_HALF = 18
const TERRACE_X = -12
/** trees round the edge */
const TREES = 11
const FLOWERS = [B.rose, B.marigold, B.buttercup, B.clover, B.bluebell, B.lavender, B.daisy, B.foxglove]

/** colours (sim/content/data/building.ts COLORS): concrete is offset 6, terracotta 4, wool 0 */
const WHITE = 0
const LIGHT_GRAY = 1
const GRAY = 2
const RED = 5
const ORANGE = 6
const YELLOW = 7
const concrete = (c: number) => colorId(c, 6)

/** the game's name, on the west terrace: LAVA in a 5 x 7 font of blocks, SURVIVAL in a 3 x 5 one (its V 5 x 5) */
const BIG: Record<string, string[]> = {
  L: ['X....', 'X....', 'X....', 'X....', 'X....', 'X....', 'XXXXX'],
  A: ['.XXX.', 'X...X', 'X...X', 'XXXXX', 'X...X', 'X...X', 'X...X'],
  V: ['X...X', 'X...X', 'X...X', 'X...X', 'X...X', '.X.X.', '..X..']
}
const GLYPHS: Record<string, string[]> = {
  L: ['X..', 'X..', 'X..', 'X..', 'XXX'],
  A: ['XXX', 'X.X', 'XXX', 'X.X', 'X.X'],
  V: ['X...X', 'X...X', 'X...X', '.X.X.', '..X..'],
  S: ['XXX', 'X..', 'XXX', '..X', 'XXX'],
  U: ['X.X', 'X.X', 'X.X', 'X.X', 'XXX'],
  R: ['XX.', 'X.X', 'XX.', 'X.X', 'X.X'],
  I: ['XXX', '.X.', '.X.', '.X.', 'XXX']
}

/**
 * which way a bench's back is (sim/shapes.ts DIRS: 0 north, 1 east, 2 south, 3 west) -> the stairs'
 * facing that puts the seat's back there
 */
const BACK_FACING = [0, 1, 2, 3]

/** build the lobby island, its bridge and the build zone round the island's middle (lx, lz) */
export const buildLobby = (lx: number, lz: number, b: LobbyBuilder) => {
  const y = LOBBY_Y
  const put = (dx: number, dy: number, dz: number, id: number) => b.put(lx + dx, y + dy, lz + dz, id)
  const fence = shapeVariant('oak_fence', KIND_CODE.fence, 0, false)
  const stairs = (name: string, facing: number, top = false) => shapeVariant(`${name}_stairs`, KIND_CODE.stairs, facing, top)
  const slab = (name: string) => shapeVariant(`${name}_slab`, KIND_CODE.slab, 0, false)
  // cells something stands on (no flower there)
  const taken = new Set<number>()
  const cell = (dx: number, dz: number) => (dx + 64) * 256 + (dz + 64)
  const take = (dx: number, dz: number, w = 1, l = 1) => {
    for (let ax = 0; ax < w; ax++) for (let az = 0; az < l; az++) taken.add(cell(dx + ax, dz + az))
  }
  const onIsland = (dx: number, dz: number, margin: number) => Math.hypot(dx, dz) <= edgeAt(Math.atan2(dz, dx)) - margin
  /** the ground under the way out to the arch (the island reaches the bridge there) */
  const bridgeFoot = (dx: number, dz: number) => dx >= 0 && dx <= ARCH_X + 1 && Math.abs(dz) <= 2
  /** the paths out of the plaza (3 wide): east to the arch, north to the well, south to the stall, west to the pond */
  const onPath = (dx: number, dz: number) =>
    (Math.abs(dz) <= 1 && dx > 0 && dx <= ARCH_X - 1) ||
    (Math.abs(dx) <= 1 && dz < 0 && dz > WELL_Z + 2) ||
    (Math.abs(dx) <= 1 && dz > 0 && dz < STALL_Z - 2) ||
    (Math.abs(dz) <= 1 && dx < 0 && dx > POND_X + 3)
  /** a weathered stone (the plaza, the paths): mostly stone bricks */
  const paving = (dx: number, dz: number) => {
    const r = hash(dx, dz, 20)
    return r < 0.12 ? B.mossy_stone_bricks : r < 0.2 ? B.cracked_stone_bricks : B.stone_bricks
  }

  // ---- the island: grass, two of dirt, then stone (specked with ores) down to points, deepest in the middle
  for (let dx = -24; dx <= 24; dx++)
    for (let dz = -24; dz <= 24; dz++) {
      const d = Math.hypot(dx, dz)
      const r = edgeAt(Math.atan2(dz, dx))
      if (d > r && !bridgeFoot(dx, dz)) continue
      const u = Math.min(1, d / r)
      const drip = u < 0.8 && hash(dx, dz, 9) < 0.12 ? 2 + Math.floor(hash(dx, dz, 10) * 4) : 0
      const depth = 3 + Math.round(13 * Math.pow(1 - u, 1.4) + hash(dx, dz, 1) * 2) + drip
      put(dx, 0, dz, B.grass_block)
      put(dx, -1, dz, B.dirt)
      put(dx, -2, dz, u > 0.85 && hash(dx, dz, 2) < 0.5 ? B.stone : B.dirt)
      for (let k = 3; k <= depth; k++) put(dx, -k, dz, underside(dx, dz, k, depth))
    }

  // ---- the plaza: paving round the fountain, a smooth stone ring with a chiselled stone at each point of the compass
  for (let dx = -9; dx <= 9; dx++)
    for (let dz = -9; dz <= 9; dz++) {
      const d = Math.hypot(dx, dz)
      if (d > BORDER) continue
      take(dx, dz)
      if (d <= POOL) {
        // the fountain's water (its floor stone), round its column
        if (dx === 0 && dz === 0) continue
        put(dx, 0, dz, B.water)
        put(dx, -1, dz, B.stone_bricks)
      } else if (d <= BASIN) {
        // its rim: a half block over the paving
        put(dx, 0, dz, B.stone_bricks)
        put(dx, 1, dz, slab('stone_brick'))
      } else if (d <= PLAZA) {
        const ring = d >= 5 && d < 6
        put(dx, 0, dz, ring ? ((dx === 0 || dz === 0) ? B.chiseled_stone_bricks : B.smooth_stone) : paving(dx, dz))
      } else put(dx, 0, dz, hash(dx, dz, 21) < 0.3 ? B.mossy_cobblestone : B.cobblestone)
    }
  // the fountain's column: chiselled stone with a capital of upturned steps, the flame on top
  for (let k = 0; k <= 2; k++) put(0, k, 0, B.chiseled_stone_bricks)
  put(1, 2, 0, stairs('stone_brick', 1, true))
  put(-1, 2, 0, stairs('stone_brick', 3, true))
  put(0, 2, 1, stairs('stone_brick', 2, true))
  put(0, 2, -1, stairs('stone_brick', 0, true))
  put(0, 3, 0, B.campfire)
  // lamp posts on the border's diagonals: three of fence, a lantern on top
  for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    for (let k = 1; k <= 3; k++) put(6 * sx, k, 6 * sz, fence)
    put(6 * sx, 4, 6 * sz, B.lantern)
  }
  // benches on the border either side of each path, facing the fountain (two steps each, back outwards)
  const bench = (dx: number, dz: number, back: number) => {
    const f = BACK_FACING[back]
    const along = back === 0 || back === 2 ? [1, 0] : [0, 1]
    put(dx, 1, dz, stairs('oak', f))
    put(dx + along[0], 1, dz + along[1], stairs('oak', f))
  }
  bench(-4, -7, 0)
  bench(3, -7, 0)
  bench(-4, 7, 2)
  bench(3, 7, 2)
  bench(7, -4, 1)
  bench(7, 3, 1)
  bench(-7, -4, 3)
  bench(-7, 3, 3)

  // ---- the paths
  for (let dx = -20; dx <= ARCH_X; dx++)
    for (let dz = -20; dz <= 20; dz++) {
      if (Math.hypot(dx, dz) <= BORDER || !onPath(dx, dz)) continue
      put(dx, 0, dz, paving(dx, dz))
      take(dx, dz)
    }

  // ---- the hedge round the plaza, open at the paths; flowers thick between it and the border
  for (let dx = -12; dx <= 12; dx++)
    for (let dz = -12; dz <= 12; dz++) {
      const d = Math.hypot(dx, dz)
      if (d <= BORDER || d >= HEDGE_OUT || taken.has(cell(dx, dz))) continue
      if (Math.abs(dx) <= 2 || Math.abs(dz) <= 2) continue
      if (d >= HEDGE_IN) {
        put(dx, 1, dz, B.oak_leaves)
        if (hash(dx, dz, 22) < 0.3) put(dx, 2, dz, B.oak_leaves)
        take(dx, dz)
      } else if (hash(dx, dz, 23) < 0.55) {
        put(dx, 1, dz, FLOWERS[Math.floor(hash(dx, dz, 24) * FLOWERS.length)])
        take(dx, dz)
      }
    }

  // ---- the well (north): a ring of cobblestone round water a step down, four posts, a stepped roof, a lantern
  for (let dx = -2; dx <= 2; dx++)
    for (let dz = WELL_Z - 2; dz <= WELL_Z + 2; dz++) {
      take(dx, dz)
      if (Math.abs(dx) === 2 || Math.abs(dz - WELL_Z) === 2) {
        const stone = hash(dx, dz, 25) < 0.3 ? B.mossy_cobblestone : B.cobblestone
        put(dx, 0, dz, stone)
        put(dx, 1, dz, stone)
      } else {
        put(dx, 0, dz, B.air)
        put(dx, -1, dz, B.water)
        put(dx, -2, dz, B.stone)
      }
    }
  for (const sx of [-2, 2]) for (const sz of [-2, 2]) for (let k = 2; k <= 3; k++) put(sx, k, WELL_Z + sz, fence)
  for (let dx = -3; dx <= 3; dx++) for (let dz = WELL_Z - 3; dz <= WELL_Z + 3; dz++) put(dx, 4, dz, slab('spruce'))
  for (let dx = -1; dx <= 1; dx++) for (let dz = WELL_Z - 1; dz <= WELL_Z + 1; dz++) put(dx, 5, dz, dx === 0 && dz === WELL_Z ? B.spruce_planks : slab('spruce'))
  put(0, 4, WELL_Z, B.spruce_planks)
  put(0, 3, WELL_Z, B.hanging_lantern)

  // ---- the market stall (south): a plank floor, four log posts, a striped awning, a table and two chairs, its goods
  for (let dx = -2; dx <= 2; dx++) for (let dz = STALL_Z - 2; dz <= STALL_Z + 2; dz++) {
    put(dx, 0, dz, B.oak_planks)
    take(dx, dz)
  }
  for (const sx of [-2, 2]) for (const sz of [-2, 2]) for (let k = 1; k <= 3; k++) put(sx, k, STALL_Z + sz, B.oak_log)
  const stripe = (dx: number) => colorId((dx & 1) === 0 ? RED : WHITE, 0)
  for (let dx = -3; dx <= 3; dx++) for (let dz = STALL_Z - 3; dz <= STALL_Z + 3; dz++) put(dx, 4, dz, stripe(dx))
  for (let dx = -1; dx <= 1; dx++) for (let dz = STALL_Z - 3; dz <= STALL_Z + 3; dz++) put(dx, 5, dz, stripe(dx))
  put(0, 1, STALL_Z, shapeVariant('oak_table', KIND_CODE.table, 0, false))
  put(-1, 1, STALL_Z, shapeVariant('oak_chair', KIND_CODE.chair, 1, false))
  put(1, 1, STALL_Z, shapeVariant('oak_chair', KIND_CODE.chair, 3, false))
  put(0, 3, STALL_Z, B.hanging_lantern)
  put(-1, 1, STALL_Z + 2, B.pumpkin)
  put(1, 1, STALL_Z + 2, B.melon)
  put(0, 1, STALL_Z + 2, B.hay_bale)
  put(3, 1, STALL_Z + 1, B.hay_bale)
  take(3, STALL_Z + 1)

  // ---- the pond (west): water a block deep in a ring of sand, reeds and ferns on the sand
  for (let dx = POND_X - 4; dx <= POND_X + 4; dx++)
    for (let dz = -4; dz <= 4; dz++) {
      const d = Math.hypot((dx - POND_X) * 0.85, dz)
      if (d > 3.3) continue
      take(dx, dz)
      if (d <= 2.2) {
        put(dx, 0, dz, B.water)
        put(dx, -1, dz, B.clay)
      } else {
        put(dx, 0, dz, B.sand)
        const r = hash(dx, dz, 26)
        if (r < 0.3) put(dx, 1, dz, B.reeds)
        else if (r < 0.45) put(dx, 1, dz, B.fern)
      }
    }

  // ---- the game's name on a terrace at the island's west edge, behind the pond, facing the plaza (players
  //      come into the lobby facing it: looking west, left is south): on a stone plinth, against the open
  //      sky, under the clouds (y 112: the browser's sky CLOUD_Y). LAVA in molten colours over SURVIVAL in
  //      white and grey, each block with a dark one behind it and a step lower, so the letters stand out
  for (let dx = SIGN_X - 2; dx <= TERRACE_X; dx++)
    for (let dz = -SIGN_HALF - 1; dz <= SIGN_HALF + 1; dz++) {
      if (dx > SIGN_X + 1 && (onIsland(dx, dz, 0) || taken.has(cell(dx, dz)))) continue
      take(dx, dz)
      const depth = 3 + Math.round(5 * Math.max(0, 1 - Math.abs(dz) / (SIGN_HALF + 2)) + hash(dx, dz, 30) * 1.5)
      const plinth = dx <= SIGN_X + 1 && Math.abs(dz) <= SIGN_HALF
      put(dx, 0, dz, plinth ? B.stone_bricks : B.grass_block)
      put(dx, -1, dz, B.dirt)
      put(dx, -2, dz, hash(dx, dz, 31) < 0.3 ? B.stone : B.dirt)
      for (let k = 3; k <= depth; k++) put(dx, -k, dz, underside(dx, dz, k, depth))
      if (!plinth) {
        if (hash(dx, dz, 32) < 0.12) put(dx, 1, dz, FLOWERS[Math.floor(hash(dx, dz, 33) * FLOWERS.length)])
        else if (hash(dx, dz, 32) < 0.3) put(dx, 1, dz, B.short_grass)
        continue
      }
      const end = Math.abs(dz) === SIGN_HALF
      put(dx, 1, dz, end ? B.chiseled_stone_bricks : B.stone_bricks)
      if (!end) put(dx, 2, dz, slab('stone_brick'))
      else if (dx === SIGN_X + 1) put(dx, 2, dz, B.lantern)
    }
  const word = (text: string, font: Record<string, string[]>, gap: number, top: number, colour: (row: number) => number, shadow: number, drop: number) => {
    let width = -gap
    for (const ch of text) width += font[ch][0].length + gap
    // read looking west: the first letter at the south (+z) end
    let at = Math.floor(width / 2)
    for (const ch of text) {
      const g = font[ch]
      const w = g[0].length
      for (let r = 0; r < g.length; r++)
        for (let c = 0; c < w; c++) {
          if (g[r][c] !== 'X') continue
          put(SIGN_X, top - r, at - c, colour(r))
          put(SIGN_X - 1, top - r - drop, at - c, shadow)
        }
      at -= w + gap
    }
  }
  word('LAVA', BIG, 2, 15, row => concrete(row < 2 ? YELLOW : row < 5 ? ORANGE : RED), colorId(RED, 4), 1)
  // (the small V five wide, as in LAVA, and the small letters' shadow straight behind them: three wide, or
  //  with the shadow a step lower, the V's foot fills and it reads as U)
  word('SURVIVAL', GLYPHS, 1, 7, row => concrete(row < 2 ? WHITE : LIGHT_GRAY), concrete(GRAY), 0)

  // ---- trees round the edge: classic round oaks, a few birches (each only where it fits, clear of everything)
  const fits = (dx: number, dz: number, w: number, l: number) => {
    for (let ax = 0; ax < w; ax++)
      for (let az = 0; az < l; az++) if (!onIsland(dx + ax, dz + az, 1) || taken.has(cell(dx + ax, dz + az)) || bridgeFoot(dx + ax, dz + az)) return false
    return true
  }
  const tree = (dx: number, dz: number, h: number, birch = false) => {
    // (none between the plaza and the game's name)
    if (dx - 2 < -9 && Math.abs(dz) < SIGN_HALF + 3) return false
    if (!fits(dx - 2, dz - 2, 5, 5)) return false
    take(dx - 2, dz - 2, 5, 5)
    const log = birch ? B.birch_log : B.oak_log
    const leaves = birch ? B.birch_leaves : B.oak_leaves
    for (let k = 1; k <= h; k++) put(dx, k, dz, log)
    // two wide layers under the top, a cross over them, a small cross on top
    for (let ly = h - 2; ly <= h + 1; ly++) {
      const rr = ly < h ? 2 : 1
      for (let ax = -rr; ax <= rr; ax++)
        for (let az = -rr; az <= rr; az++) {
          if (ax === 0 && az === 0 && ly <= h) continue
          const corner = Math.abs(ax) === rr && Math.abs(az) === rr
          if (corner && (ly >= h || hash(dx + ax, dz + az, ly) < 0.5)) continue
          put(dx + ax, ly, dz + az, leaves)
        }
    }
    return true
  }
  const trees: [number, number, number, boolean][] = [
    [-10, -11, 5, false], [11, -10, 6, false], [-11, 10, 6, false], [10, 11, 5, false],
    [-17, -4, 6, true], [16, 5, 6, true], [5, -16, 5, true], [-5, 16, 5, false], [16, -5, 5, false], [-16, 6, 5, false]
  ]
  let planted = 0
  for (const [dx, dz, h, birch] of trees) if (tree(dx, dz, h, birch)) planted++
  // then more round the edge wherever one fits, up to TREES (turning by the golden angle, nearer in first)
  for (let k = 0; k < 40 && planted < TREES; k++)
    for (const d of [14.5, 13, 16]) {
      const a = k * 2.399963
      const dx = Math.round(Math.cos(a) * d)
      const dz = Math.round(Math.sin(a) * d)
      if (tree(dx, dz, 5 + (k % 2), k % 3 === 0)) {
        planted++
        break
      }
    }
  // a few mossy boulders near the edge
  const boulder = (dx: number, dz: number, w: number, l: number) => {
    if (!fits(dx, dz, w, l)) return
    take(dx, dz, w, l)
    for (let ax = 0; ax < w; ax++)
      for (let az = 0; az < l; az++) {
        const r = hash(dx + ax, dz + az, 5)
        put(dx + ax, 1, dz + az, r < 0.45 ? B.mossy_cobblestone : r < 0.8 ? B.cobblestone : B.stone)
        if (hash(dx + ax, dz + az, 6) < 0.35) put(dx + ax, 2, dz + az, B.mossy_cobblestone)
      }
  }
  boulder(13, -14, 2, 2)
  boulder(-15, 12, 2, 1)
  boulder(-8, -17, 1, 2)
  // flowers, ferns and tufts of grass (walked through)
  for (let dx = -23; dx <= 23; dx++)
    for (let dz = -23; dz <= 23; dz++) {
      if (!onIsland(dx, dz, 1) || taken.has(cell(dx, dz)) || bridgeFoot(dx, dz) || onPath(dx, dz)) continue
      const r = hash(dx, dz, 7)
      if (r < 0.06) put(dx, 1, dz, FLOWERS[Math.floor(hash(dx, dz, 8) * FLOWERS.length)])
      else if (r < 0.08) put(dx, 1, dz, B.fern)
      else if (r < 0.2) put(dx, 1, dz, B.short_grass)
    }

  // ---- the bridge: oak planks edged with spruce, a fence along each side with a lantern every fourth post
  for (let dx = ARCH_X; dx <= ZONE_X0; dx++)
    for (let dz = -2; dz <= 2; dz++) {
      const edge = Math.abs(dz) === 2
      put(dx, 0, dz, edge ? B.spruce_planks : B.oak_planks)
      if (edge) put(dx, -1, dz, B.spruce_planks)
      if (edge && dx > ARCH_X && dx < ZONE_X0) {
        put(dx, 1, dz, fence)
        if ((dx - ARCH_X) % 4 === 2) put(dx, 2, dz, B.lantern)
      }
    }

  // ---- the build zone: flat grass on a shallower underside, a stone rim with a fence (the arch in its
  //      west side), stone corner posts with lanterns
  const mid = (ZONE_X0 + ZONE_X1) / 2
  for (let dx = ZONE_X0; dx <= ZONE_X1; dx++)
    for (let dz = -ZONE_HALF; dz <= ZONE_HALF; dz++) {
      const u = Math.max(Math.abs(dx - mid), Math.abs(dz)) / (ZONE_HALF + 0.5)
      const depth = 3 + Math.round(7 * Math.pow(1 - u, 1.2) + hash(dx, dz, 3) * 1.5)
      const underArch = dx === ZONE_X0 && Math.abs(dz) <= 2
      const rim = dx === ZONE_X0 || dx === ZONE_X1 || Math.abs(dz) === ZONE_HALF
      if (!underArch) put(dx, 0, dz, rim ? B.stone_bricks : B.grass_block)
      put(dx, -1, dz, B.dirt)
      put(dx, -2, dz, B.dirt)
      for (let k = 3; k <= depth; k++) put(dx, -k, dz, underside(dx, dz, k, depth))
      if (!rim || underArch) continue
      const corner = (dx === ZONE_X0 || dx === ZONE_X1) && Math.abs(dz) === ZONE_HALF
      const post = corner || (Math.abs(dz) === ZONE_HALF && (dx - ZONE_X0) % 6 === 0) || ((dx === ZONE_X0 || dx === ZONE_X1) && dz % 6 === 0 && dz !== 0)
      if (corner) {
        put(dx, 1, dz, B.stone_bricks)
        put(dx, 2, dz, B.lantern)
      } else {
        put(dx, 1, dz, fence)
        if (post) put(dx, 2, dz, B.lantern)
      }
    }

  // ---- the arches: stone pillars with chiselled tops, a spruce beam, a lantern hanging under each end
  // (the browser puts its name boards on the beams: client/src/lava/index.ts)
  const arch = (dx: number) => {
    for (const s of [-2, 2]) {
      for (let k = 1; k <= 3; k++) put(dx, k, s, B.stone_bricks)
      put(dx, 4, s, B.chiseled_stone_bricks)
    }
    for (let s = -3; s <= 3; s++) put(dx, 5, s, B.spruce_planks)
    for (const s of [-3, 3]) put(dx, 4, s, B.hanging_lantern)
  }
  arch(ARCH_X)
  arch(ZONE_X0)

}

/** the island's underside: stone with ores in it (seen from below), cobblestone and moss at the very tips */
const underside = (dx: number, dz: number, k: number, depth: number) => {
  const r = hash(dx * 7 + k, dz * 13 - k, 11)
  if (k >= depth - 1 && r < 0.35) return r < 0.12 ? B.mossy_cobblestone : B.cobblestone
  if (r < 0.045) return B.coal_ore
  if (r < 0.07) return B.iron_ore
  if (r < 0.08) return B.gold_ore
  if (r < 0.084 && k > 6) return B.diamond_ore
  return B.stone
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
