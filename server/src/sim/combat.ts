/**
 * Combat rules shared by the server and the browser (Java 1.9+ style): armour and its toughness,
 * how hard a swing hits (it charges up again after each swing), critical hits when falling, shields
 * that stop hits from the front, and the bow (draw time -> power -> an arrow's arc).
 */
import { ITEM_REGISTRY, type ArmorSlot } from './content/index.ts'
import { BALANCE } from './content/data/balance.ts'

/** equipment slots: head, chest, legs, feet, then the off hand */
export const EQUIP_SIZE = 5
export const OFFHAND = 4
export const ARMOR_SLOT_INDEX: Record<ArmorSlot, number> = { head: 0, chest: 1, legs: 2, feet: 3 }

type Stack = { id: string; count: number } | null | undefined

/** total armour points and toughness of what is worn */
export const armorTotals = (equip: Stack[]) => {
  let points = 0
  let toughness = 0
  for (let i = 0; i < 4; i++) {
    const a = equip[i] ? ITEM_REGISTRY.get(equip[i]!.id)?.armor : undefined
    if (!a) continue
    points += a.points
    toughness += a.toughness
  }
  return { points, toughness }
}

/** Java 1.9+: what is left of a hit after armour (points 0..20, toughness for big hits) */
export const afterArmor = (amount: number, points: number, toughness: number) =>
  amount * (1 - Math.min(20, Math.max(points / 5, points - (4 * amount) / (toughness + 8))) / 25)

/** how much a hit wears each piece of armour (Java: a quarter of the damage, at least 1) */
export const armorWear = (amount: number) => Math.max(1, Math.floor(amount / 4))

/** an empty hand (and anything not a tool) swings 4 times a second */
export const FIST_SPEED = 4
export const attackSpeedOf = (id: string | null | undefined) => (id && ITEM_REGISTRY.get(id)?.attackSpeed) || FIST_SPEED
/** charge 0..1 after `seconds` since the last swing */
export const chargeOf = (seconds: number, id: string | null | undefined) => Math.max(0, Math.min(1, seconds * attackSpeedOf(id)))
/**
 * A swing does tap + (1 - tap) x charge^2 of the weapon's damage (Java: 0.2 + 0.8 x charge^2). Here a quick
 * tap is less weak (BALANCE.combat.tapStrength), so clicking fast, or tapping on a phone, still hurts.
 */
const TAP = BALANCE.combat.tapStrength
export const strengthOf = (charge: number) => TAP + (1 - TAP) * charge * charge
/** a critical hit (falling, swing fully charged): x 1.5 */
export const CRIT = 1.5
export const CRIT_CHARGE = 0.9

/** is a shield held (main hand, or the off hand)? */
export const shieldIn = (held: Stack, offhand: Stack) => (held && ITEM_REGISTRY.get(held.id)?.use === 'shield') || (offhand && ITEM_REGISTRY.get(offhand.id)?.use === 'shield')
/**
 * A raised shield stops hits from within 90 degrees of where the player looks. `ry` is the yaw the
 * players send (atan2 of the look direction's x and z, so the look is (sin ry, cos ry)).
 */
export const shieldStops = (px: number, pz: number, ry: number, fromX: number, fromZ: number) =>
  Math.sin(ry) * (fromX - px) + Math.cos(ry) * (fromZ - pz) > 0
/** a shield works once it has been up this long (Java: 5 ticks) */
export const GUARD_DELAY = 0.25
/** what a block wears the shield: 1 + the damage (Java) */
export const shieldWear = (amount: number) => 1 + Math.floor(amount)

/** bow power 0..1 from the seconds drawn (Java's curve: full at 1 s) */
export const bowPower = (seconds: number) => {
  const t = Math.max(0, Math.min(1, seconds))
  return Math.min(1, (t * t + 2 * t) / 3)
}
/**
 * an arrow's speed at full draw (blocks per second), its gravity, drag per 1/60 s. Flatter and faster than
 * Java's 55 and 20 (the user, 2026-12-14: a shot at someone a little way off should land): over 20 blocks
 * it drops 0.4 of a block (was 1.4), over 30 blocks 0.9 (was 3.3), and gets there in 0.4 s (was 0.6), so
 * aiming at the body hits it. A bow's arrows and a launcher's fly so.
 */
export const ARROW_SPEED = 80
export const ARROW_GRAVITY = 12
export const ARROW_DRAG = 0.996
/**
 * a bow's arrow from a short draw still flies at least this share of full speed (the user, 2026-12-14:
 * arrows went only a little way: half a second drawn, 7 blocks): drawn 0.4 s it flies 24 blocks, full 41
 * (a level shot from the eye). Its blow is still the draw's (arrowDamage)
 */
export const ARROW_LEAST_FLIGHT = 0.4
/** the share of full speed a bow's arrow flies at, from its draw (0..1) */
export const arrowFlight = (power: number) => ARROW_LEAST_FLIGHT + (1 - ARROW_LEAST_FLIGHT) * Math.max(0, Math.min(1, power))
/** a thrown egg or splash potion (at its own power) flies as arrows once did */
export const THROW_SPEED = 55
export const THROW_GRAVITY = 20
/** an arrow hits for its speed: 6 at full draw (plus up to 3 more, a critical shot) */
export const arrowDamage = (power: number, random: () => number) => Math.ceil(power * 6) + (power >= 1 ? Math.floor(random() * 4) : 0)

/** the most an arrow moves between two looks for what it hits (blocks) */
const TRACE_STRIDE = 0.25
/** the longest an arrow flies (1/60 s steps: 6 s; 3 s stopped a shot aimed high in the air) */
const TRACE_STEPS = 360

export type ArrowPath = { hit: 'block' | 'mob' | 'none'; x: number; y: number; z: number; t: number; mobId: number }
/**
 * Trace an arrow from (x, y, z) along the unit direction (dx, dy, dz) at `power`: steps of 1/60 s
 * with gravity and drag, up to 6 s or out below the world. Stops in a solid block or in a mob's box (one walking on as it flies,
 * vx vz blocks a second: a player, as the shooter saw them moving), looked for every
 * TRACE_STRIDE along the way (a step at full draw is 1.3 blocks: more than a body is deep, or a wall).
 * Runs once per shot (never per frame), on the server. A thrown thing passes its own speed and
 * gravity (THROW_*).
 */
export const traceArrow = (
  x: number,
  y: number,
  z: number,
  dx: number,
  dy: number,
  dz: number,
  power: number,
  solidAt: (x: number, y: number, z: number) => boolean,
  mobs: Iterable<{ id: number; x: number; y: number; z: number; w: number; h: number; vx?: number; vz?: number }>,
  out: ArrowPath,
  speed = ARROW_SPEED,
  gravity = ARROW_GRAVITY
) => {
  let vx = dx * speed * power
  let vy = dy * speed * power
  let vz = dz * speed * power
  const step = 1 / 60
  const list = [...mobs]
  let flown = 0
  for (let i = 1; i <= TRACE_STEPS && y >= 0; i++) {
    const sx = vx * step
    const sy = vy * step
    const sz = vz * step
    // looked for at points no further apart than TRACE_STRIDE along this step
    const parts = Math.max(1, Math.ceil(Math.hypot(sx, sy, sz) / TRACE_STRIDE))
    for (let k = 1; k <= parts; k++) {
      const f = k / parts
      const px = x + sx * f
      const py = y + sy * f
      const pz = z + sz * f
      const t = (i - 1 + f) * step
      for (const m of list)
        if (
          Math.abs(px - m.x - (m.vx ?? 0) * t) <= m.w / 2 + 0.15 &&
          Math.abs(pz - m.z - (m.vz ?? 0) * t) <= m.w / 2 + 0.15 &&
          py >= m.y - 0.1 &&
          py <= m.y + m.h + 0.1
        ) {
          Object.assign(out, { hit: 'mob', x: px, y: py, z: pz, t, mobId: m.id })
          return out
        }
      if (solidAt(Math.floor(px), Math.floor(py), Math.floor(pz))) {
        // (it sticks out of the face: half a look back)
        const back = 0.5 / parts
        Object.assign(out, { hit: 'block', x: px - sx * back, y: py - sy * back, z: pz - sz * back, t, mobId: -1 })
        return out
      }
    }
    x += sx
    y += sy
    z += sz
    flown = i * step
    vy -= gravity * step
    vx *= ARROW_DRAG
    vy *= ARROW_DRAG
    vz *= ARROW_DRAG
  }
  Object.assign(out, { hit: 'none', x, y, z, t: flown, mobId: -1 })
  return out
}
