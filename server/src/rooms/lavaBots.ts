/**
 * Lava Survival bots (the user, 2026-12-14): a round with fewer than BOT_FILL players gets bots to make
 * up BOT_FILL (one player: five bots, so six in the round); BOT_FILL players or more, none. They come
 * with the round, straight onto its island (none wait in the lobby), and a bot that is out leaves the
 * room a moment later (taken down by a player, it comes back on the island like a player). They are
 * easy on purpose: slower than a player, slow to strike, softer blows (BOT_HIT), and they miss. Like a
 * player they spend the loot time mining (wood, stone, iron), make their tools and swords as they go
 * (stone, then iron), pick up what lies about (what the fallen dropped too) and keep blocks to climb
 * on; from PvP they come to fight, keeping inside the safe zone and over the lava. A fight looks like one
 * (the user, 2026-12-15: they fight well, with the bots and with us, and are still easy to beat): close
 * in, a bot circles its foe at CIRCLE (out of its own reach, in a player's), turning now and then, hops,
 * dashes in when its swing is ready and steps back after the blow (the player's turn); struck by someone
 * else it may turn on them; and only one bot goes for a player at a time (two may go for a bot).
 * Half of them come onto the island with a bow and a few arrows (the user, 2026-12-15: bots shoot too;
 * what the fallen drop is picked up as well): at a distance in plain sight a bot stands, draws and shoots
 * (a softer arrow, never a full draw's critical one, its aim wobbling), VOLLEY times, then closes in.
 * Half carry a shield in the off hand (the user, 2026-12-15: bots use shields too): circling, it is up
 * about half the time (never in the dash, the blow or the step back: the player's turn, and a blow from
 * the side gets past it), and it goes up a moment after its foe starts drawing a bow; slower behind it.
 *
 * A bot is a player in the room state (`players`: everyone sees it, can hit it and be hit by it), with
 * no browser: it is moved here on the server, one step each room step (10 a second), and what it does
 * goes through the same calls as a player's (the session's reach, tools, drops and PvP gate; the
 * match's edit gate, deaths and points). Bots are no players to the room otherwise: they take no seat
 * and keep no room open (none are left once the last player leaves).
 */
import { LOGS, SOLID, BLOCK_DEFS, B, canHarvest } from '../sim/blocks.ts'
import { ARROW_GRAVITY, ARROW_SPEED, OFFHAND, arrowFlight } from '../sim/combat.ts'
import { ACT_BOW, ACT_GUARD, ACT_HURT, ACT_MINE, ACT_SPRINT, EYE_HEIGHT } from '../sim/constants.ts'
import Inventory from '../sim/inventory.ts'
import type { SimPlayer } from '../sim/mobs.ts'
import { findPath } from '../sim/pathfind.ts'
import type { GameSession } from '../sim/session.ts'
import { KIND_CODE, SHAPE_KIND, SHAPE_OPEN } from '../sim/shapes.ts'
import type { VoxelWorld } from '../sim/voxel.ts'
import { PVP_AT, insideZone, type Zone } from '../sim/lava.ts'
import type { LavaMatch } from './lavaMatch.ts'
import { PlayerState, type WorldState } from './schema/WorldState.ts'

/** the room is made up to this many with bots (the user: fewer than 6 players, bots make it 6) */
export const BOT_FILL = 6
/** a bot's id: never a browser's session id (those have no ':') */
const BOT_PREFIX = 'bot:'

// ---- easy (the user: not hard, easy)
/** walking and running (a player walks 4.3, sprints 5.6 blocks a second) */
const WALK = 2.9
const RUN = 3.9
/**
 * a bot's blow, against a player's with the same weapon (its swings, a second and a half apart, are fully
 * charged: a wooden sword's bot blow is some 2.5, an iron one's 3.8, a third of them missing). It was 0.7
 * when the room's clock was held still and every swing after the first landed at the tap strength, 0.6;
 * 0.42 = 0.7 x 0.6 keeps the bots' blows as they were now that the clock runs (sim/lava.ts LAVA_SKY_TIME)
 */
const BOT_HIT = 0.42
/** seconds between swings (and a random part on top), the share of swings that miss, the pause before the first */
const SWING_EVERY = 1.4
const SWING_SPREAD = 0.7
const MISS = 0.3
const REACT = 0.6
/** a swing reaches this far (eye to eye; a player's reach is 3 to the body) */
const REACH = 2.7
/** how near another must be to be chased: at first, and once the bot has a good sword or the fight is on a while */
const HUNT_NEAR = 24
const HUNT_FAR = 44
/** seconds after PvP opens that the bots start looking for fights */
const HUNT_FROM = 3
/** lower than this, a bot in a fight runs off for a while */
const FLEE_BELOW = 6
const FLEE_SECONDS = 4

// ---- the fight close in
/** this near (and about level): it moves round its foe on its own feet, not on a path */
const CLOSE = 5
/** it circles at this distance while its swing is not ready: out of its own REACH, in a player's (3.5 to the body) */
const CIRCLE = 3.1
/** circling speed (sideways, and in or out to CIRCLE); the dash in when the swing is ready is RUN */
const STRAFE = 2.1
/** after a blow it steps back this long (the player's turn to strike) */
const BACK_OFF = 0.5
/** it goes round the other way after this long (and a random part) */
const TURN_EVERY = 0.9
const TURN_SPREAD = 1.6
/** a hop now and then (for the look: a bot strikes no harder in the air, never a critical blow) */
const HOP_EVERY = 2.2
const HOP_SPREAD = 3
/** struck by another while it fights someone, it turns on them this often (when they are about as near) */
const TURN_ON = 0.6
/** a chase that has not come close in this long is given up (and that one left alone a while) */
const CHASE_MOST = 14

// ---- the bow
/** this share of bots comes onto the island with a bow and some arrows (as if from a chest) */
const BOW_SHARE = 0.5
const ARROWS_MIN = 6
const ARROWS_MAX = 12
/** it shoots at a foe this far off (blocks), in plain sight, VOLLEY times at most before it closes in */
const BOW_NEAR = 7
const BOW_FAR = 26
const VOLLEY = 3
/** a draw (seconds, and a random part), and the pause after a shot (it goes on after them meanwhile) */
const DRAW = 1.1
const DRAW_SPREAD = 0.4
const SHOT_GAP = 1.2
/** a drawn bow is held this long (from the draw's start) for a clear shot, then let down */
const DRAW_HOLD = 2.6
/** its draw (under a full one: never a critical shot), the arrow's share of a player's, its aim's wobble (radians, at most) */
const BOT_POWER = 0.9
const BOT_ARROW = 0.35
const AIM_WOBBLE = 0.12

// ---- the shield
/** this share of bots comes onto the island with a shield in the off hand (as if from a chest) */
const SHIELD_SHARE = 0.5
/** circling, the shield is up this long (and a random part), then down this long: about half the time up */
const GUARD_UP = 0.9
const GUARD_UP_SPREAD = 0.8
const GUARD_DOWN = 0.7
const GUARD_DOWN_SPREAD = 0.7
/** its foe draws a bow: the shield goes up after this long (and a random part) */
const GUARD_REACT = 0.45
const GUARD_REACT_SPREAD = 0.5
/** its speed behind the shield */
const GUARD_SLOW = 0.6

// ---- body
const HP = 20
const GRAVITY = 25
const JUMP = 7.6
/** health back: a point every REGEN_EVERY seconds once nothing has hurt it for REGEN_AFTER */
const REGEN_EVERY = 4
const REGEN_AFTER = 6
/** in the lava, and outside the safe zone: hurt this much a second */
const LAVA_HURT = 4
const ZONE_HURT = 1
/** a fallen bot comes back up in the lobby after this long (a player's death screen and respawn) */
const RESPAWN = 4
/** a blow in the last this many seconds names its striker when the bot falls */
const CREDIT = 10

// ---- work
/** blocks looked through for work round the bot (each side; up and down less) */
const SCAN = 10
/** blocks kept for climbing over the lava (cobblestone, dirt, spare planks) */
const KEEP_BLOCKS = 20
/** planks kept for making tools */
const KEEP_PLANKS = 6
/** a block given up on is left alone this long (seconds) */
const SKIP_FOR = 20
/** the lava this near under the feet: climb */
const CLIMB_AT = 1.7
/** a block is mined from this near (eye to its middle) */
const MINE_REACH = 4.2
/** a walk that gets no nearer by PROGRESS in STUCK_AFTER seconds is given up (a wall, a pit, a ledge) */
const STUCK_AFTER = 3
const PROGRESS = 0.3
/** at most this many bots go for the same bot at once, and for the same player (easy: no ganging up on a player) */
const MOST_ON_ONE = 2
const MOST_ON_PLAYER = 1
/** one given up on in a fight is left alone this long (seconds) */
const SKIP_FOE = 8

const NAMES = [
  'Ember', 'Flint', 'Pebble', 'Cinder', 'Moss', 'Rusty', 'Nova', 'Pip', 'Sparky', 'Dusk', 'Echo', 'Gravel', 'Juno', 'Kit', 'Lumen',
  'Maple', 'Nimbus', 'Onyx', 'Quill', 'Rook', 'Sable', 'Tinder', 'Umber', 'Wren', 'Yarrow', 'Zephyr', 'Basalt', 'Clove', 'Fennel', 'Hazel'
]

/** what a bot wants to mine (block id -> kind) */
const ORE_IRON = B.iron_ore
const STONEY = new Uint8Array(BLOCK_DEFS.length)
STONEY[B.stone] = 1
STONEY[B.cobblestone] = 1
const DIRTY = new Uint8Array(BLOCK_DEFS.length)
DIRTY[B.dirt] = 1
DIRTY[B.grass_block] = 1
DIRTY[B.sand] = 1

type Mode = 'idle' | 'walk' | 'mine' | 'fight' | 'flee' | 'collect' | 'climb' | 'craft'

type Bot = {
  id: string
  name: string
  n: number
  inv: Inventory
  p: PlayerState
  /** what the session is given for this bot's blows and blocks (kept in step with p) */
  sim: SimPlayer
  health: number
  vy: number
  kx: number
  kz: number
  /** where it faces, as a player's browser sends it (network/index.ts): atan2(dx, dz), 0 = +z */
  yaw: number
  pitch: number
  mode: Mode
  /** seconds to the next decision */
  think: number
  /** where it walks to (feet) */
  goal: { x: number; y: number; z: number } | null
  path: number[]
  pathI: number
  pathAt: number
  /** the block being mined, and seconds of mining left */
  mine: { x: number; y: number; z: number } | null
  mineLeft: number
  /** the one it fights, its next swing, and since when it chases */
  foe: string | null
  swingAt: number
  foeSince: number
  /** close in: which way round it goes (1 or -1), when it turns, when its step back ends, its next hop, and
   * whether it is circling now (it runs only in a dash or a chase) */
  strafe: number
  turnAt: number
  backUntil: number
  hopAt: number
  circling: boolean
  /** when it last was close to its foe (or took them on) */
  metAt: number
  /** given its bow (or not) on the island this round; a draw's start (0: none) and length, the next shot, shots at this foe */
  armed: boolean
  drawAt: number
  drawFor: number
  shotAt: number
  volley: number
  /** its shield up (the session's guard), the circling's spell of it up or down and when that turns, and when it
   * raises it against a bow its foe draws (0: they draw none) */
  guarding: boolean
  guardSpell: boolean
  guardNext: number
  sawDraw: number
  /** an item lying about it goes for */
  item: number
  /** the last blow on it */
  lastHit: { id: string; at: number } | null
  hurtAt: number
  regen: number
  /** seconds a mode has gone on without getting nearer (gives up) */
  stuck: number
  near: number
  /** seconds left of a flight, a pause (a craft, a look round) */
  until: number
  /** blocks given up on ("x,y,z" -> when), items and foes too (id -> when) */
  skip: Map<string, number>
  skipItem: Map<number, number>
  skipFoe: Map<string, number>
  /** the walk's nearest yet to its goal, and when it last got nearer */
  prog: number
  progAt: number
  /** a climb goes up until the feet are this high; the next block goes down at climbAt */
  climbTo: number
  climbAt: number
  respawn: number
  /** the sidebar's swing counter */
  swings: number
}

/** what the bots need of the room */
export type BotHost = {
  state: WorldState
  world: VoxelWorld
  session: GameSession
  nameOf(id: string): string
  chat(text: string): void
}

const isBotId = (id: string) => id.startsWith(BOT_PREFIX)
const cellKey = (x: number, y: number, z: number) => `${x},${y},${z}`
const isLog = (name: string) => name.endsWith('_log')
const SWORDS = ['iron_sword', 'stone_sword', 'wooden_sword'] as const
const PICKS = ['iron_pickaxe', 'stone_pickaxe', 'wooden_pickaxe'] as const

export class LavaBots {
  private list: Bot[] = []
  /** the bots' ids, in the order they came (the match's lobby spots follow it) */
  readonly ids: string[] = []
  private time = 0
  private made = 0
  match: LavaMatch | null = null

  constructor(private host: BotHost) {}

  has(id: string) {
    return isBotId(id) && this.list.some(b => b.id === id)
  }
  inv(id: string) {
    return this.find(id)?.inv ?? null
  }
  private find(id: string) {
    if (!isBotId(id)) return undefined
    return this.list.find(b => b.id === id)
  }

  /**
   * No bots while everyone waits in the lobby (they come with a round, on its island: fill), and none at
   * all once no player is left; a bot in a round plays it out.
   */
  sync(players: number, lobby: boolean) {
    if (!lobby && players > 0) return
    while (this.list.length) this.remove(this.list[this.list.length - 1])
  }

  /** a round is starting: as many bots as make it up to BOT_FILL with its players (the match puts them on the island) */
  fill(players: number) {
    const want = players > 0 ? Math.max(0, BOT_FILL - players) : 0
    while (this.list.length < want) this.add()
  }

  private add() {
    const match = this.match
    if (!match) return
    const taken = new Set<string>()
    this.host.state.players.forEach(p => taken.add(p.displayName))
    let name = ''
    for (let k = 0; k < 20 && (!name || taken.has(name)); k++) name = `${NAMES[Math.floor(Math.random() * NAMES.length)]}${10 + Math.floor(Math.random() * 90)}`
    const n = ++this.made
    const id = `${BOT_PREFIX}${n}`
    const p = new PlayerState()
    p.playerId = `guest_bot${n}`
    p.username = name
    p.displayName = name
    p.equipped = ''
    p.proportions = ''
    p.emote = ''
    p.emoteAt = 0
    p.dead = false
    p.held = ''
    p.off = ''
    p.act = 0
    p.swing = 0
    p.ry = 0
    p.rx = 0
    const b: Bot = {
      id, name, n, inv: new Inventory(), p, sim: { id, x: 0, y: 0, z: 0, dead: false, ry: 0 },
      health: HP, vy: 0, kx: 0, kz: 0, yaw: 0, pitch: 0, mode: 'idle', think: Math.random(), goal: null, path: [], pathI: 0, pathAt: -99,
      mine: null, mineLeft: 0, foe: null, swingAt: 0, foeSince: 0, strafe: Math.random() < 0.5 ? 1 : -1, turnAt: 0, backUntil: 0, hopAt: 0, circling: false, metAt: 0, armed: false, drawAt: 0, drawFor: 0, shotAt: 0, volley: 0, guarding: false, guardSpell: false, guardNext: 0, sawDraw: 0, item: -1, lastHit: null, hurtAt: -99, regen: 0, stuck: 0, near: Infinity,
      until: 0, skip: new Map(), skipItem: new Map(), skipFoe: new Map(), prog: Infinity, progAt: 0, climbTo: 0, climbAt: 0,
      respawn: 0, swings: 0
    }
    this.list.push(b)
    this.ids.push(id)
    const at = match.lobbyFor(id)
    p.x = at.x
    p.y = at.y + EYE_HEIGHT
    p.z = at.z
    this.host.state.players.set(id, p)
  }

  private remove(b: Bot) {
    this.match?.left(b.id)
    this.list.splice(this.list.indexOf(b), 1)
    this.ids.splice(this.ids.indexOf(b.id), 1)
    this.host.state.players.delete(b.id)
  }

  /** what the match tells a bot (as it would tell a player's browser) */
  message(id: string, type: string, msg: unknown) {
    const b = this.find(id)
    if (!b) return
    if (type === 'lava_burn') this.die(b)
    // taken down by a player: still in the round, the match brings it back on the island (lava_go 'arena')
    else if (type === 'lava_down') b.respawn = 0
    // out (also after being taken down, with nowhere left to come back to): it leaves the room soon
    else if (type === 'lava_out' && b.p.dead && b.respawn <= 0) b.respawn = RESPAWN
    else if (type === 'lava_go') {
      const to = (msg as { to?: string }).to
      // (the match has put it there already: p) back up at full health, everything it was doing dropped
      b.p.dead = false
      b.health = HP
      b.vy = b.kx = b.kz = 0
      b.lastHit = null
      b.respawn = 0
      this.drop(b, 'idle')
      b.think = 0.5 + Math.random() * (to === 'arena' ? 1.5 : 3)
      b.skip.clear()
      b.skipItem.clear()
      b.skipFoe.clear()
      // onto the island for the first time this round (after its starter kit): a bow and arrows, now and then
      if (to === 'arena' && !b.armed) {
        b.armed = true
        if (Math.random() < BOW_SHARE) {
          b.inv.add('bow', 1)
          b.inv.add('arrow', ARROWS_MIN + Math.floor(Math.random() * (ARROWS_MAX - ARROWS_MIN + 1)))
        }
        if (Math.random() < SHIELD_SHARE && !b.inv.equip[OFFHAND]) b.inv.equip[OFFHAND] = { id: 'shield', count: 1 }
      }
    }
  }

  /** hurt (after armour) by a blow or an arrow from (x, z) */
  hurt(id: string, amount: number, x: number, z: number) {
    const b = this.find(id)
    if (!b || b.p.dead || amount <= 0) return
    const dx = b.p.x - x
    const dz = b.p.z - z
    const d = Math.hypot(dx, dz) || 1
    b.kx = (dx / d) * 5
    b.kz = (dz / d) * 5
    if (b.vy <= 0) b.vy = 4
    this.damage(b, amount)
  }

  /** a player (or bot) struck it: named if it falls soon, and it fights back */
  hitBy(id: string, by: string) {
    const b = this.find(id)
    if (!b || b.p.dead) return
    b.lastHit = { id: by, at: this.time }
    if (!this.match?.canHit(by)) return
    if (b.mode !== 'fight' && b.mode !== 'flee') return this.fight(b, by)
    // in a fight with someone else: on the one who struck it now and then (when they are about as near)
    if (b.mode === 'fight' && b.foe !== by && Math.random() < TURN_ON) {
      const q = this.host.state.players.get(by)
      const f = b.foe ? this.host.state.players.get(b.foe) : undefined
      if (!q) return
      const dq = Math.hypot(q.x - b.p.x, q.z - b.p.z)
      if (!f || dq < Math.hypot(f.x - b.p.x, f.z - b.p.z) + 1.5) this.fight(b, by)
    }
  }

  /** each room step */
  tick(dt: number) {
    this.time += dt
    const match = this.match
    if (!match) return
    let gone: Bot | null = null
    for (const b of this.list) {
      const p = b.p
      if (p.dead) {
        // out of the round: it leaves the room a moment after (no bots wait in the lobby; taken down by a
        // player, the match brings it back on the island instead: respawn 0)
        if (b.respawn > 0 && (b.respawn -= dt) <= 0) gone = b
        continue
      }
      if (match.inRound && match.isAlive(b.id)) this.roundStep(b, dt)
      // (the round is over: it waits where it stands until the next lobby takes it away)
      else if (b.mode !== 'idle') this.drop(b, 'idle')
      if (p.dead) continue
      this.physics(b, dt)
      // what others see: where it looks, what it holds, what it does
      p.ry = b.yaw
      p.rx = b.pitch
      p.held = b.inv.held?.id ?? ''
      p.off = b.inv.offhand?.id ?? ''
      let act = 0
      if (b.mode === 'mine' && b.mineLeft > 0 && b.goal === null) act |= ACT_MINE
      if ((b.mode === 'fight' && !b.circling) || b.mode === 'flee') act |= ACT_SPRINT
      if (b.mode === 'fight' && b.drawAt > 0) act |= ACT_BOW
      if (b.guarding) act |= ACT_GUARD
      if (this.time - b.hurtAt < 0.45) act |= ACT_HURT
      p.act = act
    }
    if (gone) this.remove(gone)
  }

  // ------------------------------------------------------------------ the round

  private roundStep(b: Bot, dt: number) {
    const match = this.match!
    const p = b.p
    const feet = p.y - EYE_HEIGHT
    const level = match.level
    // the lava and the red zone hurt (the match's own check burns it down when far in)
    const zone = match.zone
    if (feet < level - 0.1) this.damage(b, LAVA_HURT * dt)
    else if (zone && !insideZone(p.x, p.z, zone)) this.damage(b, ZONE_HURT * dt)
    if (p.dead) return
    // health back slowly
    if (b.health < HP && this.time - b.hurtAt > REGEN_AFTER && (b.regen += dt) >= REGEN_EVERY) {
      b.regen = 0
      b.health = Math.min(HP, b.health + 1)
    }
    if ((b.think -= dt) <= 0) {
      b.think = 0.35 + Math.random() * 0.25
      this.decide(b)
    }
    switch (b.mode) {
      case 'fight':
        this.fightStep(b, dt)
        break
      case 'mine':
        this.mineStep(b, dt)
        break
      case 'climb':
        this.climbStep(b)
        break
      case 'flee':
      case 'walk':
      case 'collect':
        if (!this.follow(b, dt, b.mode === 'flee' ? RUN : WALK)) {
          // there, or stuck: an item it could not get to is left alone a while (and it works itself loose)
          const g = b.goal
          const stuck = this.time - b.progAt > STUCK_AFTER
          if (b.mode === 'collect' && this.host.session.sim.items.has(b.item)) b.skipItem.set(b.item, this.time)
          b.goal = null
          if (b.mode !== 'flee') b.mode = 'idle'
          if (g && stuck) this.unstick(b, g.y)
        }
        break
      default:
        break
    }
    if (b.until > 0) b.until -= dt
  }

  /** what to do now: keep alive first (the lava, the zone), then a fight, what lies about, tools, work */
  private decide(b: Bot) {
    const match = this.match!
    const p = b.p
    const t = match.roundTime
    const feet = p.y - EYE_HEIGHT
    const level = match.level
    // a climb runs its course (climbStep ends it)
    if (b.mode === 'climb') return
    if (b.skip.size + b.skipItem.size + b.skipFoe.size > 48) this.prune(b)
    this.wearShield(b)
    // the lava close under the feet: climb (on blocks it carries), or get to higher ground
    if (feet < level + CLIMB_AT) {
      if (this.buildBlock(b)) return this.climb(b, level + CLIMB_AT + 0.4)
      const high = this.higherGround(b, level)
      if (high) return this.walk(b, high.x, high.y, high.z, 'walk')
    }
    // ground it may walk to: high enough over the lava not to have to climb again at once (off a tower it
    // built it would only build another, block after block)
    const safe = level + CLIMB_AT + 0.6
    // the safe zone: be inside where it closes to (with a margin), before anything else; but where only low
    // ground is left, it stays (on its tower) until the red zone itself is on it
    const goal = match.zoneGoal
    const zone = match.zone
    const outNow = !!zone && !insideZone(p.x, p.z, zone, -0.5)
    if (goal && !insideZone(p.x, p.z, goal, -2)) {
      if (b.mode === 'walk' && b.goal && insideZone(b.goal.x, b.goal.z, goal, -1)) return
      const spot = this.spotIn(goal, safe) ?? (outNow ? this.spotIn(goal, level + 1) : null)
      if (spot) return this.walk(b, spot.x, spot.y, spot.z, 'walk')
    }
    // a flight runs its course
    if (b.mode === 'flee' && b.until > 0) return
    // a fight: carried on, or found
    if (match.canHit(b.id)) {
      if (b.mode === 'fight' && b.foe && this.foeOk(b, b.foe, HUNT_FAR + 8)) {
        if (b.health <= FLEE_BELOW && Math.random() < 0.5) return this.flee(b)
        // a long chase: someone much nearer instead (a bot after one that runs after another never catches it)
        const f = this.host.state.players.get(b.foe)
        const df = f ? Math.hypot(f.x - p.x, f.z - p.z) : 0
        if (df > CLOSE + 3) {
          const other = this.nearestFoe(b, df * 0.5)
          if (other) return this.fight(b, other)
        }
        return
      }
      const range = this.bestSword(b) !== 'wooden_sword' || t > PVP_AT + 60 ? HUNT_FAR : HUNT_NEAR
      const foe = t > PVP_AT + HUNT_FROM ? this.nearestFoe(b, range) : null
      if (foe && b.health > FLEE_BELOW) return this.fight(b, foe)
    }
    if (b.mode === 'mine' && b.mine) return
    if (b.mode === 'collect' && b.goal && this.host.session.sim.items.has(b.item)) return
    // what lies about (dropped by its own mining, or by the fallen)
    const item = this.nearItem(b, level)
    if (item) {
      b.item = item.id
      return this.walk(b, item.x, item.y, item.z, 'collect')
    }
    // make what it can
    if (this.craft(b)) {
      b.mode = 'craft'
      b.until = 1
      b.goal = null
      return
    }
    if (b.mode === 'craft' && b.until > 0) return
    // work: the next block it needs, one it can get to (a few tried: one it cannot reach is left alone)
    const want = this.wants(b)
    if (want)
      for (let k = 0; k < 3; k++) {
        const at = this.scanFor(b, want, level)
        if (!at) break
        this.setMode(b, 'mine')
        this.aim(b, at.x + 0.5, at.y, at.z + 0.5)
        if (this.reaches(b, at)) {
          b.mine = at
          b.mineLeft = this.digTime(b, this.host.world.getBlock(at.x, at.y, at.z))
          b.stuck = 0
          return
        }
        b.skip.set(cellKey(at.x, at.y, at.z), this.time)
        this.setMode(b, 'idle')
      }
    // nothing near: off somewhere else on the island (inside the zone)
    if (b.mode === 'walk' && b.goal) return
    const a = match.arenaNow
    const area = goal ?? { x: a.cx, z: a.cz, r: a.half - 6 }
    const spot = this.spotIn(area, safe)
    if (spot) this.walk(b, spot.x, spot.y, spot.z, 'walk')
  }

  private setMode(b: Bot, mode: Mode) {
    b.mode = mode
    b.goal = null
    b.path.length = 0
    b.mine = null
    // out of a fight the shield goes down
    if (mode !== 'fight') this.guard(b, false)
  }
  /**
   * Stuck on the way to a goal at feet height `goalY`: a roof over its head that stops a jump up is dug
   * out; under its goal (in a pit, at a ledge), up a block on what it carries. True: it does one of them.
   */
  private unstick(b: Bot, goalY: number) {
    const p = b.p
    const feet = p.y - EYE_HEIGHT
    if (goalY < feet + 0.4) return false
    const w = this.host.world
    const x = Math.floor(p.x)
    const y = Math.floor(feet + 0.01)
    const z = Math.floor(p.z)
    const roof = w.getBlock(x, y + 2, z)
    if (SOLID[roof] && (BLOCK_DEFS[roof]?.hardness ?? -1) >= 0 && this.match!.canEdit(b.id, x, y + 2, z)) {
      this.setMode(b, 'mine')
      b.mine = { x, y: y + 2, z }
      b.mineLeft = this.digTime(b, roof)
      b.stuck = 0
      return true
    }
    if (goalY > feet + 0.9 && this.buildBlock(b)) {
      this.climb(b, y + 1)
      return true
    }
    return false
  }

  /** up on blocks it carries until the feet are at `to` */
  private climb(b: Bot, to: number) {
    this.setMode(b, 'climb')
    b.climbTo = to
    b.climbAt = 0
  }
  /** what it gave up on long enough ago is forgotten (the maps stay small) */
  private prune(b: Bot) {
    for (const [k, at] of b.skip) if (this.time - at >= SKIP_FOR) b.skip.delete(k)
    for (const [k, at] of b.skipItem) if (this.time - at >= SKIP_FOR) b.skipItem.delete(k)
    for (const [k, at] of b.skipFoe) if (this.time - at >= SKIP_FOE) b.skipFoe.delete(k)
  }
  private drop(b: Bot, mode: Mode) {
    this.setMode(b, mode)
    b.foe = null
    b.until = 0
    b.drawAt = 0
    b.sawDraw = 0
    this.guard(b, false)
  }

  // ---- fighting

  private fight(b: Bot, foe: string) {
    if (b.foe !== foe) {
      b.swingAt = Math.max(b.swingAt, this.time + REACT)
      b.volley = 0
      b.drawAt = 0
    }
    this.setMode(b, 'fight')
    b.foe = foe
    b.foeSince = this.time
    b.stuck = 0
    b.near = Infinity
    b.circling = false
    b.hopAt = this.time + 1 + Math.random() * HOP_SPREAD
    b.metAt = this.time
  }

  private flee(b: Bot) {
    const foe = b.foe ? this.host.state.players.get(b.foe) : undefined
    const p = b.p
    let dx = foe ? p.x - foe.x : Math.random() - 0.5
    let dz = foe ? p.z - foe.z : Math.random() - 0.5
    const d = Math.hypot(dx, dz) || 1
    dx /= d
    dz /= d
    const x = p.x + dx * 10
    const z = p.z + dz * 10
    const top = this.host.world.topY(Math.floor(x), Math.floor(z))
    this.walk(b, x, top + 1, z, 'flee')
    b.until = FLEE_SECONDS
  }

  /** still worth fighting: in the round, alive, near enough and not far up a tower */
  private foeOk(b: Bot, id: string, range: number) {
    const q = this.host.state.players.get(id)
    if (!q || q.dead || !this.match!.canHit(id)) return false
    return this.canGetAt(b, q) && (q.x - b.p.x) ** 2 + (q.z - b.p.z) ** 2 < range * range
  }

  /** not too far up or down to get at: a little higher (a hill, a tower) only near, with blocks to climb on */
  private canGetAt(b: Bot, q: PlayerState) {
    const dy = q.y - b.p.y
    if (dy < -6) return false
    if (dy <= 3.5) return true
    return dy < 9 && (q.x - b.p.x) ** 2 + (q.z - b.p.z) ** 2 < 64 && this.buildBlock(b) !== null
  }

  /** the nearest it may fight: not one it gave up on lately, nor one enough other bots are on already
   * (MOST_ON_ONE on a bot, MOST_ON_PLAYER on a player) */
  private nearestFoe(b: Bot, range: number) {
    let best: string | null = null
    let bestD = range * range
    this.host.state.players.forEach((q, id) => {
      if (id === b.id || q.dead || !this.match!.canHit(id)) return
      if (!this.canGetAt(b, q)) return
      const gave = b.skipFoe.get(id)
      if (gave !== undefined && this.time - gave < SKIP_FOE) return
      let on = 0
      for (const o of this.list) if (o !== b && o.mode === 'fight' && o.foe === id) on++
      if (on >= (isBotId(id) ? MOST_ON_ONE : MOST_ON_PLAYER)) return
      const d = (q.x - b.p.x) ** 2 + (q.z - b.p.z) ** 2
      if (d < bestD) {
        bestD = d
        best = id
      }
    })
    return best
  }

  private fightStep(b: Bot, dt: number) {
    const foe = b.foe ? this.host.state.players.get(b.foe) : undefined
    if (!b.foe || !foe || !this.foeOk(b, b.foe, HUNT_FAR + 8)) return this.drop(b, 'idle')
    const p = b.p
    const dx = foe.x - p.x
    const dz = foe.z - p.z
    const dy = foe.y - p.y
    const d = Math.hypot(dx, dz)
    this.faceTo(b, dx, dy, dz)
    // its foe drawing a bow: the shield goes up a moment later (shot at from further than the sword's reach)
    if (foe.act & ACT_BOW) {
      if (b.sawDraw === 0) b.sawDraw = this.time + GUARD_REACT + Math.random() * GUARD_REACT_SPREAD
    } else b.sawDraw = 0
    const arrows = b.sawDraw > 0 && this.time >= b.sawDraw && d > 3
    // a bow at a distance (in plain sight): stand, draw, shoot
    if (this.archery(b, foe, dx, dy, dz, d)) return
    this.select(b, this.bestSword(b))
    const ready = this.time >= b.swingAt
    const inReach = d * d + dy * dy <= REACH * REACH
    // in reach with its swing ready: shield down, strike (and miss some), then a step back
    if (ready && inReach) {
      b.swingAt = this.time + SWING_EVERY + Math.random() * SWING_SPREAD
      b.backUntil = this.time + BACK_OFF
      this.guard(b, false)
      this.swing(b)
      if (Math.random() >= MISS) {
        this.syncSim(b)
        this.host.session.attackPlayer(b.sim, b.foe, b.inv, false, BOT_HIT)
      }
    }
    // near and about level with them: round them on its own feet
    if (d < CLOSE && Math.abs(dy) < 1.6) {
      this.duel(b, dt, dx, dz, d, this.time >= b.swingAt, arrows)
      this.faceTo(b, dx, dy, dz)
      b.goal = null
      b.path.length = 0
      b.stuck = 0
      b.near = d
      b.metAt = this.time
      return
    }
    b.circling = false
    if (this.time - b.metAt > CHASE_MOST) {
      b.skipFoe.set(b.foe, this.time)
      return this.drop(b, 'idle')
    }
    if (inReach) {
      this.guard(b, false)
      b.stuck = 0
      return
    }
    // after them: the way there now and then (they move), behind the shield while they draw a bow at it
    this.guard(b, arrows)
    if (!b.goal || this.time - b.pathAt > 0.8 || (b.goal.x - foe.x) ** 2 + (b.goal.z - foe.z) ** 2 > 4) this.aim(b, foe.x, foe.y - EYE_HEIGHT, foe.z)
    this.follow(b, dt, b.guarding ? RUN * GUARD_SLOW : RUN)
    // right under them (up a hill it cannot walk, on their tower): up a block at a time to them
    if (dy > 1.2 && d < 2.5 && b.stuck > 1 && b.vy === 0 && this.unstick(b, foe.y - EYE_HEIGHT)) return
    // given up on (and left alone a while) when it gets no nearer for a while
    if (d < b.near - 0.5) {
      b.near = d
      b.stuck = 0
    } else if ((b.stuck += dt) > 6) {
      b.skipFoe.set(b.foe, this.time)
      this.drop(b, 'idle')
    }
  }

  /**
   * A foe BOW_NEAR to BOW_FAR off in plain sight, with a bow and arrows: it stands, draws for DRAW and lets
   * go (aimed at their middle, or their head when only that shows, and over the arrow's drop, wobbling up to
   * AIM_WOBBLE either way), VOLLEY shots a foe; out of sight while it draws, it holds the bow drawn for a clear
   * shot up to DRAW_HOLD. Between shots (SHOT_GAP) it goes on after them. True: it is at the bow this step.
   */
  private archery(b: Bot, foe: PlayerState, dx: number, dy: number, dz: number, d: number) {
    const drawing = b.drawAt > 0
    // a foe run off far after its shots were spent: a new volley
    if (!drawing && b.volley >= VOLLEY && d > 14 && this.time > b.shotAt + 5) b.volley = 0
    const can = b.volley < VOLLEY && d >= (drawing ? BOW_NEAR - 2 : BOW_NEAR) && d <= BOW_FAR && Math.abs(dy) < 10 && b.inv.count('arrow') > 0 && b.inv.count('bow') > 0
    if (!can || (!drawing && this.time < b.shotAt)) {
      b.drawAt = 0
      return false
    }
    // how far under their eye it can see them (their middle, else their head), NaN: out of sight
    const under = this.sightOf(b, foe)
    if (!drawing) {
      if (Number.isNaN(under)) return false
      b.drawAt = this.time
      b.drawFor = DRAW + Math.random() * DRAW_SPREAD
    } else if (Number.isNaN(under) && this.time - b.drawAt > DRAW_HOLD) {
      b.drawAt = 0
      b.shotAt = this.time + 0.4
      return false
    }
    this.select(b, 'bow')
    this.guard(b, false)
    b.goal = null
    b.path.length = 0
    b.stuck = 0
    b.circling = true
    b.metAt = this.time
    if (this.time - b.drawAt < b.drawFor || Number.isNaN(under)) return true
    // let go: at what it sees of them, over the drop on the way, with a wobble
    const dist = Math.hypot(d, dy)
    const t = dist / (ARROW_SPEED * arrowFlight(BOT_POWER))
    const yaw = Math.atan2(dx, dz) + (Math.random() - Math.random()) * AIM_WOBBLE
    const pitch = Math.atan2(dy - under + 0.5 * ARROW_GRAVITY * t * t, d) + (Math.random() - Math.random()) * AIM_WOBBLE
    b.yaw = yaw
    b.pitch = pitch
    this.syncSim(b)
    const c = Math.cos(pitch)
    this.host.session.shoot(b.sim, Math.sin(yaw) * c, Math.sin(pitch), Math.cos(yaw) * c, BOT_POWER, b.inv, 0, BOT_ARROW)
    b.drawAt = 0
    b.shotAt = this.time + SHOT_GAP + Math.random() * 0.6
    b.volley++
    return true
  }

  /** where it can see them: 0.6 under their eye (their middle) or 0.15 (their head), NaN neither */
  private sightOf(b: Bot, foe: PlayerState) {
    if (this.clearShot(b, foe, 0.6)) return 0.6
    if (this.clearShot(b, foe, 0.15)) return 0.15
    return NaN
  }
  /** its shield up or down (only with one in the off hand): the session's guard, blocking from the front */
  private guard(b: Bot, on: boolean) {
    if (on && b.inv.offhand?.id !== 'shield') on = false
    if (on === b.guarding) return
    b.guarding = on
    this.syncSim(b)
    this.host.session.setGuard(b.sim, on, b.inv)
  }
  /** a shield it picked up goes into the empty off hand */
  private wearShield(b: Bot) {
    if (b.inv.equip[OFFHAND]) return
    const i = b.inv.slots.findIndex(s => s?.id === 'shield')
    if (i < 0) return
    b.inv.equip[OFFHAND] = b.inv.slots[i]
    b.inv.slots[i] = null
    b.inv.changed()
  }

  /** nothing solid on the line from its eye to `under` below theirs */
  private clearShot(b: Bot, foe: PlayerState, under: number) {
    const w = this.host.world
    const p = b.p
    const tx = foe.x - p.x
    const ty = foe.y - under - p.y
    const tz = foe.z - p.z
    const len = Math.hypot(tx, ty, tz)
    const n = Math.ceil(len / 0.4)
    for (let i = 1; i < n; i++) {
      const k = i / n
      if (SOLID[w.getBlock(Math.floor(p.x + tx * k), Math.floor(p.y + ty * k), Math.floor(p.z + tz * k))]) return false
    }
    return true
  }

  /**
   * Close to its foe: round them sideways at CIRCLE (turning now and then), in at a run when its swing is
   * ready, back for BACK_OFF after it, and a hop now and then. A block in the way: over it when there is
   * room, else round the other way. Never off into the lava (move).
   */
  private duel(b: Bot, dt: number, dx: number, dz: number, d: number, ready: boolean, arrows: boolean) {
    const ux = d > 0.01 ? dx / d : 1
    const uz = d > 0.01 ? dz / d : 0
    if (this.time >= b.turnAt) {
      if (Math.random() < 0.65) b.strafe = -b.strafe
      b.turnAt = this.time + TURN_EVERY + Math.random() * TURN_SPREAD
    }
    const back = this.time < b.backUntil
    let inward: number
    let speed = STRAFE
    let side = 1
    if (back) inward = -1
    else if (ready) {
      inward = 1
      speed = RUN
      side = 0.35
    } else inward = Math.max(-1, Math.min(1, (d - CIRCLE) * 1.5))
    b.circling = !ready || back
    // the shield: up and down in spells while it circles (or against a bow drawn at it), never in the dash or the step back
    if (this.time >= b.guardNext) {
      b.guardSpell = !b.guardSpell
      b.guardNext = this.time + (b.guardSpell ? GUARD_UP + Math.random() * GUARD_UP_SPREAD : GUARD_DOWN + Math.random() * GUARD_DOWN_SPREAD)
    }
    this.guard(b, !ready && !back && (b.guardSpell || arrows))
    if (b.guarding) speed *= GUARD_SLOW
    let mx = ux * inward - uz * b.strafe * side
    let mz = uz * inward + ux * b.strafe * side
    const m = Math.hypot(mx, mz) || 1
    mx /= m
    mz /= m
    const step = speed * dt
    const p = b.p
    const x0 = p.x
    const z0 = p.z
    this.move(b, mx * step, mz * step)
    const grounded = b.vy === 0 && this.onGround(b)
    if (Math.abs(p.x - x0) + Math.abs(p.z - z0) < step * 0.3 && grounded) {
      if (this.free(x0 + mx * 0.7, p.y - EYE_HEIGHT + 1.02, z0 + mz * 0.7)) b.vy = JUMP
      else {
        b.strafe = -b.strafe
        b.turnAt = this.time + TURN_EVERY
      }
    }
    if (this.time >= b.hopAt) {
      b.hopAt = this.time + HOP_EVERY + Math.random() * HOP_SPREAD
      if (grounded && b.vy === 0) b.vy = JUMP * 0.8
    }
  }

  // ---- mining and making

  /** the kind of block it wants next, or null: iron for a sword, wood for tools, stone, then blocks to climb on */
  private wants(b: Bot): Uint8Array | null {
    const inv = b.inv
    const planks = this.planks(b)
    const stone = inv.count('cobblestone')
    const pick = this.bestPick(b)
    if (pick && pick !== 'wooden_pickaxe' && this.swordTier(b) < 2 && inv.count('iron_ingot') < 2) return this.ironIds
    if (planks < KEEP_PLANKS) return LOGS
    if (pick && (stone < 5 || this.blocks(b) < KEEP_BLOCKS)) return STONEY
    if (this.blocks(b) < KEEP_BLOCKS) return DIRTY
    return null
  }
  private ironIds = (() => {
    const a = new Uint8Array(BLOCK_DEFS.length)
    a[ORE_IRON] = 1
    return a
  })()

  /** the nearest block of that kind round it it can get at: open to the air, over the lava, its to change */
  private scanFor(b: Bot, kinds: Uint8Array, level: number) {
    const w = this.host.world
    const match = this.match!
    const fx = Math.floor(b.p.x)
    const fy = Math.floor(b.p.y - EYE_HEIGHT)
    const fz = Math.floor(b.p.z)
    let best: { x: number; y: number; z: number } | null = null
    let bestD = Infinity
    const y0 = Math.max(Math.ceil(level) + 1, fy - 3)
    for (let y = y0; y <= fy + 4; y++)
      for (let dx = -SCAN; dx <= SCAN; dx++)
        for (let dz = -SCAN; dz <= SCAN; dz++) {
          const x = fx + dx
          const z = fz + dz
          const id = w.getBlock(x, y, z)
          if (!kinds[id]) continue
          // never what it stands on; what is at its height or over it before the ground (no digging itself
          // into a pit)
          const dy = y - fy
          if (dy < 0 && dx === 0 && dz === 0) continue
          // stone and earth from the top down (no tunnels with a roof it cannot jump under); a tree anywhere
          if (!LOGS[id] && SOLID[w.getBlock(x, y + 1, z)]) continue
          const d = dx * dx + dz * dz + (dy >= 0 ? dy * dy * 2 : -dy * 14) + Math.random() * 6
          if (d >= bestD) continue
          if (!this.open(x, y, z) || !match.canEdit(b.id, x, y, z)) continue
          const k = cellKey(x, y, z)
          const at = b.skip.get(k)
          if (at !== undefined && this.time - at < SKIP_FOR) continue
          best = { x, y, z }
          bestD = d
        }
    return best
  }

  /** a face of the block is open (it can be reached) */
  private open(x: number, y: number, z: number) {
    const w = this.host.world
    return !SOLID[w.getBlock(x, y + 1, z)] || !SOLID[w.getBlock(x + 1, y, z)] || !SOLID[w.getBlock(x - 1, y, z)] || !SOLID[w.getBlock(x, y, z + 1)] || !SOLID[w.getBlock(x, y, z - 1)]
  }

  /** how long a block takes: harder blocks longer, the right tool quicker (easy: a little slower than a player) */
  private digTime(b: Bot, id: number) {
    const hard = Math.max(0.2, BLOCK_DEFS[id]?.hardness ?? 1)
    const tool = this.toolFor(b, id)
    const pickaxe = tool?.endsWith('_pickaxe')
    const fast = tool === 'iron_pickaxe' ? 0.25 : tool === 'stone_pickaxe' ? 0.35 : pickaxe ? 0.5 : 1
    return 0.4 + hard * fast
  }

  /** the tool to hold for a block: a pickaxe that can take it, else the bare hand (wood, earth) */
  private toolFor(b: Bot, id: number): string | null {
    for (const pick of PICKS) if (b.inv.count(pick) > 0 && canHarvest(id, pick)) return pick
    return null
  }

  private mineStep(b: Bot, dt: number) {
    const at = b.mine
    const w = this.host.world
    if (!at) return this.drop(b, 'idle')
    const id = w.getBlock(at.x, at.y, at.z)
    if (id === B.air || !BLOCK_DEFS[id] || BLOCK_DEFS[id].liquid) return this.drop(b, 'idle')
    const p = b.p
    const dx = at.x + 0.5 - p.x
    const dy = at.y + 0.5 - p.y
    const dz = at.z + 0.5 - p.z
    const d2 = dx * dx + dy * dy + dz * dz
    if (d2 > MINE_REACH * MINE_REACH) {
      // on the way
      if (!this.follow(b, dt, WALK) || (b.stuck += dt) > 8) {
        b.skip.set(cellKey(at.x, at.y, at.z), this.time)
        this.drop(b, 'idle')
        if (this.time - b.progAt > STUCK_AFTER) this.unstick(b, at.y)
        return
      }
      return
    }
    b.goal = null
    this.faceTo(b, dx, dy, dz)
    const tool = this.toolFor(b, id)
    if (tool) this.select(b, tool)
    else this.selectEmpty(b)
    // a swing now and then while it digs
    if (Math.floor((b.mineLeft - dt) / 0.3) !== Math.floor(b.mineLeft / 0.3)) this.swing(b)
    if ((b.mineLeft -= dt) > 0) return
    this.syncSim(b)
    if (this.match!.canEdit(b.id, at.x, at.y, at.z)) this.host.session.breakBlock(b.sim, at.x, at.y, at.z, b.inv)
    b.mine = null
    b.mode = 'idle'
    // (the drops are picked up on the next decision)
    b.think = Math.min(b.think, 0.3)
  }

  /** planks it has, counting each log as four */
  private planks(b: Bot) {
    let n = 0
    for (const s of b.inv.slots) if (s) n += s.id.endsWith('_planks') ? s.count : isLog(s.id) ? s.count * 4 : 0
    return n
  }
  /** use up planks (logs sawn into oak planks as needed) */
  private spendPlanks(b: Bot, n: number) {
    const inv = b.inv
    for (let guard = 0; guard < 16 && n > 0; guard++) {
      const s = inv.slots.find(q => q && q.id.endsWith('_planks'))
      if (s) {
        const k = Math.min(n, s.count)
        inv.remove(s.id, k)
        n -= k
        continue
      }
      const log = inv.slots.find(q => q && isLog(q.id))
      if (!log) return false
      inv.remove(log.id, 1)
      inv.add('oak_planks', 4)
    }
    return n <= 0
  }
  /** blocks to climb on */
  private blocks(b: Bot) {
    return b.inv.count('cobblestone') + b.inv.count('dirt') + b.inv.count('sand') + Math.max(0, this.planks(b) - KEEP_PLANKS)
  }

  private swordTier(b: Bot) {
    const s = this.bestSword(b)
    return s === 'iron_sword' ? 2 : s === 'stone_sword' ? 1 : 0
  }
  private bestSword(b: Bot) {
    for (const s of SWORDS) if (b.inv.count(s) > 0) return s
    return 'wooden_sword'
  }
  private bestPick(b: Bot) {
    for (const s of PICKS) if (b.inv.count(s) > 0) return s
    return null
  }

  /** make the next tool it has the things for (one at a time): a pickaxe, a stone pickaxe, swords */
  private craft(b: Bot) {
    const inv = b.inv
    const make = (item: string, need: [string, number][], planks: number) => {
      for (const [id, n] of need) if (inv.count(id) < n) return false
      if (this.planks(b) < planks) return false
      for (const [id, n] of need) inv.remove(id, n)
      this.spendPlanks(b, planks)
      inv.add(item, 1)
      this.swing(b)
      return true
    }
    if (!this.bestPick(b)) return make('wooden_pickaxe', [], 4)
    if (this.bestPick(b) === 'wooden_pickaxe') {
      if (make('stone_pickaxe', [['cobblestone', 3]], 1)) return true
    }
    const tier = this.swordTier(b)
    if (tier < 2 && make('iron_sword', [['iron_ingot', 2]], 1)) return true
    if (tier < 1 && inv.count('cobblestone') >= 4 && make('stone_sword', [['cobblestone', 2]], 1)) return true
    return false
  }

  // ---- climbing over the lava

  /** the block it would build with (a stack it carries), or null */
  private buildBlock(b: Bot): string | null {
    for (const name of ['cobblestone', 'dirt', 'sand', 'oak_planks', 'stone_bricks']) if (b.inv.count(name) > 0) return name
    for (const s of b.inv.slots) if (s && s.id.endsWith('_planks')) return s.id
    for (const s of b.inv.slots) if (s && isLog(s.id)) return s.id
    return null
  }

  /** one block up (until the feet are at climbTo): stand on the middle of the cell, a block put where the feet were */
  private climbStep(b: Bot) {
    const match = this.match!
    const p = b.p
    const feet = p.y - EYE_HEIGHT
    if (feet >= b.climbTo - 0.01) return this.drop(b, 'idle')
    if (b.vy !== 0 || this.time < b.climbAt) return
    const w = this.host.world
    const x = Math.floor(p.x)
    const y = Math.floor(feet + 0.01)
    const z = Math.floor(p.z)
    const name = this.buildBlock(b)
    const id = name ? (B as Record<string, number>)[name] : undefined
    if (!name || id === undefined || SOLID[w.getBlock(x, y + 2, z)] || SOLID[w.getBlock(x, y, z)] || !match.canEdit(b.id, x, y, z)) return this.drop(b, 'idle')
    p.x = x + 0.5
    p.z = z + 0.5
    p.y = y + 1 + EYE_HEIGHT
    this.host.session.putBlock(x, y, z, id)
    b.inv.remove(name, 1)
    this.select(b, name)
    this.swing(b)
    b.pitch = -1.2
    b.climbAt = this.time + 0.45
  }

  /** the highest ground near (for one with nothing to build with) */
  private higherGround(b: Bot, level: number) {
    const w = this.host.world
    const fx = Math.floor(b.p.x)
    const fz = Math.floor(b.p.z)
    const zone = this.match!.zone
    let best: { x: number; y: number; z: number } | null = null
    let bestY = Math.floor(b.p.y - EYE_HEIGHT)
    for (let dx = -8; dx <= 8; dx += 2)
      for (let dz = -8; dz <= 8; dz += 2) {
        const x = fx + dx
        const z = fz + dz
        if (zone && !insideZone(x + 0.5, z + 0.5, zone)) continue
        const top = w.topY(x, z) + 1
        if (top > bestY + 1 && top > level + 1) {
          bestY = top
          best = { x: x + 0.5, y: top, z: z + 0.5 }
        }
      }
    return best
  }

  // ---- what lies about

  private nearItem(b: Bot, level: number) {
    let best: { id: number; x: number; y: number; z: number } | null = null
    let bestD = 8 * 8
    const p = b.p
    const feet = p.y - EYE_HEIGHT
    for (const it of this.host.session.sim.items.values()) {
      if (it.y < level + 0.5 || Math.abs(it.y - feet) > 3) continue
      const gave = b.skipItem.get(it.id)
      if (gave !== undefined && this.time - gave < SKIP_FOR) continue
      const d = (it.x - p.x) ** 2 + (it.z - p.z) ** 2
      if (d < bestD && b.inv.room(it.item) > 0) {
        bestD = d
        best = { id: it.id, x: it.x, y: it.y, z: it.z }
      }
    }
    return best
  }

  // ------------------------------------------------------------------ moving

  /** a spot inside a zone (or the island) on ground over the lava */
  private spotIn(z: Zone, minFeet: number) {
    const w = this.host.world
    for (let k = 0; k < 12; k++) {
      // (well inside the circle: 0.6 of its radius)
      const r = Math.max(1, z.r * 0.6) * Math.sqrt(Math.random())
      const ang = Math.random() * Math.PI * 2
      const x = Math.floor(z.x + Math.cos(ang) * r)
      const zz = Math.floor(z.z + Math.sin(ang) * r)
      const top = w.topY(x, zz)
      if (top + 1 >= minFeet) return { x: x + 0.5, y: top + 1, z: zz + 0.5 }
    }
    return null
  }

  private walk(b: Bot, x: number, y: number, z: number, mode: Mode) {
    this.setMode(b, mode)
    this.walkTo(b, x, y, z)
    b.stuck = 0
  }
  private walkTo(b: Bot, x: number, y: number, z: number) {
    this.aim(b, x, y, z)
  }
  /** a new goal (feet), its way there, and the watch on getting nearer started over */
  private aim(b: Bot, x: number, y: number, z: number) {
    if (b.goal) {
      b.goal.x = x
      b.goal.y = y
      b.goal.z = z
    } else b.goal = { x, y, z }
    b.prog = Infinity
    b.progAt = this.time
    this.plan(b)
  }

  /** from where its way ends (or where it stands), the block is in reach */
  private reaches(b: Bot, at: { x: number; y: number; z: number }) {
    const path = b.path
    const n = path.length
    const x = n ? path[n - 3] + 0.5 : b.p.x
    const eye = (n ? path[n - 2] : b.p.y - EYE_HEIGHT) + EYE_HEIGHT
    const z = n ? path[n - 1] + 0.5 : b.p.z
    return (at.x + 0.5 - x) ** 2 + (at.y + 0.5 - eye) ** 2 + (at.z + 0.5 - z) ** 2 <= (MINE_REACH - 0.2) ** 2
  }

  /** the way to its goal (the monsters' path search: steps of one up, drops of three, round walls), never under the lava */
  private plan(b: Bot) {
    const g = b.goal
    b.pathAt = this.time
    b.pathI = 0
    if (!g) {
      b.path.length = 0
      return
    }
    const p = b.p
    const path = findPath(this.host.world, p.x, p.y - EYE_HEIGHT, p.z, g.x, g.y, g.z, id => this.tall(id))
    const level = this.match?.inRound ? this.match.level : -Infinity
    let n = 0
    while (n < path.length && path[n + 1] >= level) n += 3
    path.length = n
    b.path = path
  }
  private tall(id: number) {
    const k = SHAPE_KIND[id]
    return k === KIND_CODE.fence || k === KIND_CODE.wall || (k === KIND_CODE.gate && !SHAPE_OPEN[id])
  }

  /** a step along its path (true while there is more to go; false there, or stuck: no nearer for STUCK_AFTER) */
  private follow(b: Bot, dt: number, speed: number) {
    const g = b.goal
    if (!g) return false
    const p = b.p
    const feet = p.y - EYE_HEIGHT
    const left = Math.hypot(g.x - p.x, g.z - p.z) + Math.abs(g.y - feet) * 0.5
    if (left < b.prog - PROGRESS) {
      b.prog = left
      b.progAt = this.time
    } else if (this.time - b.progAt > STUCK_AFTER) return false
    let tx: number
    let ty: number
    let tz: number
    if (b.pathI < b.path.length) {
      tx = b.path[b.pathI] + 0.5
      ty = b.path[b.pathI + 1]
      tz = b.path[b.pathI + 2] + 0.5
    } else {
      // the path's end: straight on to the goal when it is that near, else a fresh path in a while
      if ((g.x - p.x) ** 2 + (g.z - p.z) ** 2 < 0.5 && Math.abs(g.y - feet) < 1.5) return false
      if (this.time - b.pathAt > 1.5) this.plan(b)
      if (b.path.length === 0) return (g.x - p.x) ** 2 + (g.z - p.z) ** 2 > 2.25 && this.time - b.pathAt < 1.4 ? this.stepTo(b, dt, speed, g.x, g.y, g.z) : false
      return true
    }
    const dx = tx - p.x
    const dz = tz - p.z
    if (dx * dx + dz * dz < 0.06 && Math.abs(feet - ty) < 0.7) {
      b.pathI += 3
      return true
    }
    return this.stepTo(b, dt, speed, tx, ty, tz)
  }

  /** move towards (x, z), jumping up a block in the way */
  private stepTo(b: Bot, dt: number, speed: number, x: number, y: number, z: number) {
    const p = b.p
    const feet = p.y - EYE_HEIGHT
    const dx = x - p.x
    const dz = z - p.z
    const d = Math.hypot(dx, dz)
    if (d < 0.01) return true
    b.yaw = Math.atan2(dx, dz)
    b.pitch = 0
    if (y > feet + 0.4 && b.vy === 0 && this.onGround(b)) b.vy = JUMP
    const step = Math.min(d, speed * dt)
    this.move(b, (dx / d) * step, (dz / d) * step)
    return true
  }

  /** move by (mx, mz), each way on its own (it slides along walls); never off into the lava */
  private move(b: Bot, mx: number, mz: number) {
    const p = b.p
    const feet = p.y - EYE_HEIGHT
    if (mx !== 0 && this.free(p.x + mx, feet, p.z)) p.x += mx
    if (mz !== 0 && this.free(p.x, feet, p.z + mz)) p.z += mz
  }

  /** room for the body here, and ground over the lava under it */
  private free(x: number, feet: number, z: number) {
    const w = this.host.world
    const bx = Math.floor(x)
    const bz = Math.floor(z)
    const y = Math.floor(feet + 0.05)
    if (SOLID[w.getBlock(bx, y, bz)] || SOLID[w.getBlock(bx, y + 1, bz)] || SOLID[w.getBlock(bx, Math.floor(feet + 1.75), bz)]) return false
    const match = this.match
    if (match?.inRound) {
      const ground = w.groundY(bx, bz, feet + 0.01)
      if (ground + 1 < match.level + 0.2 && feet >= match.level) return false
    }
    return true
  }

  private onGround(b: Bot) {
    const p = b.p
    const feet = p.y - EYE_HEIGHT
    const ground = this.host.world.groundY(Math.floor(p.x), Math.floor(p.z), feet + 0.01)
    return feet - (ground + 1) < 0.02
  }

  /** gravity, a jump, a knock back */
  private physics(b: Bot, dt: number) {
    const p = b.p
    if (b.kx !== 0 || b.kz !== 0) {
      this.move(b, b.kx * dt, b.kz * dt)
      const f = Math.max(0, 1 - 6 * dt)
      b.kx *= f
      b.kz *= f
      if (Math.abs(b.kx) + Math.abs(b.kz) < 0.05) b.kx = b.kz = 0
    }
    const w = this.host.world
    let feet = p.y - EYE_HEIGHT
    const surface = w.groundY(Math.floor(p.x), Math.floor(p.z), feet + 0.01) + 1
    if (b.vy > 0 || feet > surface + 0.001) {
      // exact over the step (a jump at 10 steps a second, velocity first, topped out at 0.78 of a block: no
      // step up a block was ever cleared); JUMP rises 1.15
      let next = feet + b.vy * dt - 0.5 * GRAVITY * dt * dt
      b.vy -= GRAVITY * dt
      // a ceiling stops a jump
      if (b.vy > 0 && SOLID[w.getBlock(Math.floor(p.x), Math.floor(next + 1.8), Math.floor(p.z))]) {
        b.vy = 0
        next = feet
      }
      if (next <= surface) {
        next = surface
        b.vy = 0
      }
      feet = next
    } else if (feet < surface) {
      // stuck in a block (put there by someone): up onto it
      feet = surface
      b.vy = 0
    }
    // fell off the world: gone (as the lava would)
    if (feet < -10) return this.die(b)
    p.y = feet + EYE_HEIGHT
  }

  // ------------------------------------------------------------------ the body

  private faceTo(b: Bot, dx: number, dy: number, dz: number) {
    b.yaw = Math.atan2(dx, dz)
    b.pitch = Math.atan2(dy, Math.hypot(dx, dz) || 0.001)
  }

  private swing(b: Bot) {
    b.p.swing = (b.p.swing + 1) & 255
  }

  private select(b: Bot, item: string) {
    const inv = b.inv
    if (inv.held?.id === item) return
    const i = inv.slots.findIndex(s => s?.id === item)
    if (i < 0) return
    if (i < 9) inv.selected = i
    else {
      // into the hotbar's first slot (swapped)
      const s = inv.slots[i]
      inv.slots[i] = inv.slots[0]
      inv.slots[0] = s
      inv.selected = 0
    }
  }
  private selectEmpty(b: Bot) {
    const i = b.inv.slots.findIndex((s, k) => k < 9 && !s)
    if (i >= 0) b.inv.selected = i
  }

  private syncSim(b: Bot) {
    const s = b.sim
    s.x = b.p.x
    s.y = b.p.y
    s.z = b.p.z
    s.ry = b.p.ry
    s.dead = b.p.dead
  }

  private damage(b: Bot, amount: number) {
    b.health -= amount
    b.hurtAt = this.time
    b.regen = 0
    if (b.health <= 0) this.die(b)
  }

  /** out of the round: everything it carried falls where it stood, its striker (if any) named and given the kill */
  private die(b: Bot) {
    if (b.p.dead) return
    const match = this.match
    this.syncSim(b)
    b.sim.dead = false
    this.host.session.playerDied(b.sim, b.inv)
    const hit = b.lastHit
    const killer = hit && this.time - hit.at < CREDIT ? hit.id : null
    if (killer) this.host.chat(`${b.name} was slain by ${this.host.nameOf(killer)}`)
    b.lastHit = null
    b.p.dead = true
    b.health = 0
    b.respawn = RESPAWN
    this.drop(b, 'idle')
    match?.died(b.id, killer)
  }
}
