import * as THREE from 'three'
import { FIST_DOWN, RIG_SCALE, RemoteAvatar, SWING_SECS, heldModelFor, placeHeld, type AvatarPose } from '../bloxity/avatar'
import { boxity } from '../bloxity'
import { quality } from '../bloxity/quality'
import { ACT_BOW, ACT_GUARD, ACT_HURT, ACT_MINE, ACT_SIT, ACT_SNEAK, ACT_SPRINT, EYE_HEIGHT as SHARED_EYE, PLAYER_HEIGHT, SNEAK_EYE_HEIGHT } from '../../../server/src/sim/constants.ts'
import { STEP_EVERY, STEP_FIRST } from '../audio/underfoot'
import NameTags from './nameTags'
import { addHeldLight, heldGlow } from '../voxel/heldLight'
import { Track, type Pose } from './interp'
import { frameNow, isMobile, uploadFirst } from '../utils'
import { buildPlayerGeometry, LEFT_HINGE, playerMaterial, RIGHT_HINGE, SkinAtlas, skinUrls } from './playerModel'
import AvatarCards from './avatarCards'

// Rendering for other players.
//  - The nearest N players (N from the quality preset and the governor below) get a fully dressed
//    Boxity avatar.
//  - Every other real player is a card: a picture of their own dressed avatar from the side we see
//    them, stepping as they walk (avatarCards.ts: one draw call for up to 6 looks).
//  - Bots, and a player whose look is still being photographed, are the dressed avatar's own six-box
//    body in their own skin, walking and looking about in the vertex shader (playerModel.ts): ONE
//    instanced draw call for all of them.
// Each player also owns a lightweight Group (no draw call) at their feet that
// carries the rig and chat bubbles.
const MAX_PLAYERS = 25
const EYE_HEIGHT = SHARED_EYE
/** others' footsteps are worked out this near (blocks; audio hears them to 16) */
const STEP_NEAR = 17
/** others this near (blocks, eye to eye) are solid to us: we bump into them, no block is put inside them */
const SOLID_NEAR = 8
/** a sneaking player's eye is this much lower: their feet stay on the ground */
const SNEAK_DROP = SHARED_EYE - SNEAK_EYE_HEIGHT
// re-evaluate who gets a dressed avatar this often
const LOD_INTERVAL = 1000
/** name tags: within this distance (blocks; they fade out before it, nameTags.ts) */
const NAME_FAR = 48
/** dressed players further than this (blocks) are posed every 4th frame only (small on screen) */
const ANIMATE_FAR = 40
/**
 * Real avatars for everyone inside the view distance, as many as the frame can carry: the count goes
 * up one a second while the drawn frame is well under the draw-call and triangle budgets (and the
 * frame rate holds), down one when it is near them. Never more than HARD_MAX, never fewer than the
 * preset's own number while there is room.
 */
const HARD_MAX = { LOW: 14, MEDIUM: 16, HIGH: 24 } as const
const CALL_BUDGET = isMobile ? 80 : 150
const TRI_BUDGET = { LOW: 100_000, MEDIUM: 300_000, HIGH: 300_000 } as const
/** the tag floats this far above the eye (over the head) */
const NAME_UP = 0.48
/** a body falls apart (particles shatter) only this near (blocks): further off it is a few pixels */
const SHATTER_NEAR = 64
/**
 * back from the dead, a player stays hidden this long (ms): their word that they live can come a moment
 * before their new place (drawn ~150 ms in the past), and they were seen where they fell for a frame or two
 */
const REVIVE_HIDE_MS = 450

/** a match's bot (server/src/rooms/lavaBots.ts: guest_bot<n>): no look of its own */
const isBot = (playerId: string) => playerId.startsWith('guest_bot')
/** who is dressed first: real players, then bots; nearest first in each */
const byDressOrder = (a: { playerId: string; dist: number }, b: { playerId: string; dist: number }) =>
  Number(isBot(a.playerId)) - Number(isBot(b.playerId)) || a.dist - b.dist

// the stand-ins' instance colours: as they are, and red for a moment when hurt (as the dressed rig)
const WHITE = new THREE.Color(1, 1, 1)
const HURT_TINT = new THREE.Color(1, 0.42, 0.42)
/** a sneaking stand-in is this much shorter (its eye where the sneaking eye is) */
const CROUCH_SQUASH = 1 - SNEAK_EYE_HEIGHT / SHARED_EYE
/** the stand-ins' walk, as the dressed rig's: stride (radians a block), full swing at this speed (blocks / s) */
const STRIDE = 2.6
const FULL_SWING_SPEED = 4.3
const TWO_PI = Math.PI * 2
/** a blow we strike shows on them at once for this long (ms; their own browser's word comes a moment later) */
const STRUCK_MS = 400
/** within this long of the last flash they cannot be hurt again (their hurt cooldown: no new flash) */
const HURT_COOLDOWN_MS = 500
/**
 * A stand-in's held item (a tool, a sword, a block: the dressed rig's own meshes) is drawn this near only
 * (blocks, by preset: a slow phone draws fewer), a draw call each: small on screen further off. Its right arm moves as the dressed rig's (a
 * little forwards holding something; up and across for a blow, again and again mining)
 */
const HELD_FAR = { LOW: 16, MEDIUM: 24, HIGH: 32 } as const
const ARM_HOLD = -0.3
const ARM_SWING = -1.5
/** drawing a bow (ACT_BOW): the right arm straight out in front, the bow in its fist */
const ARM_BOW = -1.45
/** the off hand: a little forwards holding something, up in front with a shield held up (ACT_GUARD) */
const ARM_OFF = -0.2
const ARM_GUARD = -1.0
/** the left arm's walk swing (playerModel.ts PARTS: the other way to the right's) */
const ARM_WALK_L = 0.6
/** the right arm's own move: a bow drawn, a shield held up in it (none in the off hand), or holding something and a blow */
const rightArm = (act: number, held: string, off: string, sw: number) =>
  act & ACT_BOW ? ARM_BOW : act & ACT_GUARD && held === 'shield' && off !== 'shield' ? ARM_GUARD : (held ? ARM_HOLD : 0) + sw * ARM_SWING
/** the left arm's: a shield held up, or holding something */
const leftArm = (act: number, off: string) => (!off ? 0 : act & ACT_GUARD && off === 'shield' ? ARM_GUARD : ARM_OFF)
/** the right arm's walk swing (playerModel.ts PARTS: the arm's swing at a full stride) */
const ARM_WALK = -0.6

// scratch objects reused every frame (no allocation in the render loop)
const dummy = new THREE.Object3D()
const ndc = new THREE.Vector3()
// scratch for picking a player under the crosshair
const pickBox = new THREE.Box3()
const pickHit = new THREE.Vector3()
/** where a player is drawn this frame (reused) */
const drawn: Pose = { x: 0, y: 0, z: 0, ry: 0 }
// scratch for a stand-in's held item: the arm's turn, the fist below the shoulder, the item's place in it
const armTurn = new THREE.Matrix4()
const armBack = new THREE.Matrix4()
const fistDown = new THREE.Matrix4().makeTranslation(0, -FIST_DOWN * RIG_SCALE, 0)
const rigScale = new THREE.Matrix4().makeScale(RIG_SCALE, RIG_SCALE, RIG_SCALE)
const placer = new THREE.Object3D()

export type PlayerSnapshot = {
  x: number
  y: number
  z: number
  ry: number
  playerId?: string
  username?: string
  displayName?: string
  equipped?: string
  proportions?: string
  emote?: string
  emoteAt?: number
  rx?: number
  held?: string
  off?: string
  act?: number
  swing?: number
  dead?: boolean
}

type Tracked = {
  x: number
  y: number
  z: number
  ry: number
  /** the server's snapshots: drawn a little in the past, evenly between two (network/interp.ts) */
  track: Track
  seen: number
  root: THREE.Group
  avatar: RemoteAvatar | null
  dist: number
  equipped: string
  proportions: string
  emote: string
  emoteAt: number
  playerId: string
  moving: boolean
  /** the name over the head: its cell in the name tag atlas (-1 none), the name drawn there */
  cell: number
  name: string
  /** what the dressed avatar shows (walk, look, actions, held items); filled every frame */
  pose: AvatarPose
  /** hurt: when our blow landed (frameNow), their own word (ACT_HURT) as last seen, drawn red now */
  struckAt: number
  hurtBit: boolean
  hurtShown: boolean
  /** when the last flash began (frameNow) */
  hurtFrom: number
  /** walked since their last footstep (blocks) */
  stepDist: number
  /** how bright what they hold glows (a torch, a lantern...: heldLight.ts; 0 none) */
  glow: number
  /** the stand-in's skin: its atlas cell (0 the built-in skin), the look and SDK state it was chosen for */
  skin: number
  skinLook: string
  skinSdk: boolean
  /** the stand-in's stride (radians) */
  phase: number
  /** the stand-in's held item (made the first time they hold one, then reused), its id, its place in the fist */
  held: THREE.Mesh | null
  heldId: string
  heldAt: THREE.Matrix4 | null
  /** the same for the off hand (a shield) */
  heldL: THREE.Mesh | null
  heldLId: string
  heldLAt: THREE.Matrix4 | null
  /** the stand-in's arm swing: how far through (1 done), the server's swing count it last saw */
  swingT: number
  lastSwing: number
  /** dead as last seen (their body fell apart then and is hidden until they come back), and when they did */
  dead: boolean
  revivedAt: number
  /** their card's look (avatarCards.ts; -1 none: a bot, or no room), the look and SDK state it was chosen for */
  card: number
  cardLook: string
  cardProps: string
  cardSdk: boolean
}

const parseJson = (s: string | undefined): Record<string, never> => {
  if (!s) return {}
  try {
    return JSON.parse(s)
  } catch {
    return {}
  }
}

export default class RemotePlayers {
  constructor(scene: THREE.Scene, camera: THREE.Camera) {
    this.scene = scene
    this.camera = camera
    this.skins = new SkinAtlas()
    const geometry = buildPlayerGeometry()
    // per stand-in: stride phase, swing, skin cell, the head's pitch (the walk in the vertex shader)
    this.walk = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PLAYERS * 4), 4)
    this.walk.setUsage(THREE.DynamicDrawUsage)
    geometry.setAttribute('aWalk', this.walk)
    // per stand-in: the right arm's own move (radians: holding something, a blow, mining)
    this.arm = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PLAYERS * 2), 2)
    this.arm.setUsage(THREE.DynamicDrawUsage)
    geometry.setAttribute('aAct', this.arm)
    this.bodies = new THREE.InstancedMesh(geometry, playerMaterial(this.skins.texture), MAX_PLAYERS)
    this.bodies.count = 0
    // (hidden while empty: three still sets up an instanced mesh's buffers for a draw of none)
    this.bodies.visible = false
    // instances move around the whole world, skip per-mesh frustum culling
    this.bodies.frustumCulled = false
    // the instances are placed: the mesh stays at the origin (no matrix work per frame)
    this.bodies.matrixAutoUpdate = false
    // every stand-in has its colour from the start (the same shader all along: no compile at the first blow)
    for (let i = 0; i < MAX_PLAYERS; i++) this.bodies.setColorAt(i, WHITE)
    scene.add(this.bodies)
    this.tags = new NameTags(scene)
    this.cards = new AvatarCards(scene)
  }

  /** the cards: pictures of the others' own avatars (beyond the dressed few) */
  private cards: AvatarCards
  /** the world's light on entities now (ambient + sun on a face turned towards it: main sets it) */
  light = 1.25

  /** before the frame is drawn (and counted): the next look's photographs, a step of them */
  shootCards(renderer: THREE.WebGLRenderer) {
    this.cards.shoot(renderer, this.now)
  }

  /** every player's name over their head: one draw call */
  tags: NameTags
  /** another player was hurt (their cry, from where they are) */
  onHurt: ((x: number, y: number, z: number) => void) | null = null
  /** another player near took a step (their feet) */
  onStep: ((x: number, y: number, z: number) => void) | null = null
  /**
   * a player or a bot was killed in view (not far): their body falls apart where it stood (main: particles
   * shatter), feet at (x, y, z) facing ry, in the colours of `colors` from `at` (their skin's, playerModel.ts)
   */
  onShatter: ((x: number, y: number, z: number, ry: number, colors: Float32Array, at: number) => void) | null = null
  /**
   * the bodies of the others near, solid to us (control: we bump into them, no block is put inside
   * them): for each of the first `count`, x, feet, z and height, as drawn this frame
   */
  readonly solids = { data: new Float32Array(MAX_PLAYERS * 4), count: 0 }

  scene: THREE.Scene
  camera: THREE.Camera
  /** everyone not dressed: the six-box stand-ins (one draw call) */
  bodies: THREE.InstancedMesh
  private walk: THREE.InstancedBufferAttribute
  private arm: THREE.InstancedBufferAttribute
  private skins: SkinAtlas
  /** stand-ins placed this frame */
  private boxes = 0
  /** the platform SDK is here this frame (a stand-in's skin is chosen again when it arrives) */
  private hasSdk = false
  tracked = new Map<string, Tracked>()
  frame = 0
  index = 0
  alpha = 0
  delta = 0
  selfId = ''
  now = 0
  lastLod = 0
  // sorted scratch list for LOD selection (reused)
  private byDistance: Tracked[] = []
  /** stand-ins' held items are drawn this near (squared blocks: the preset's HELD_FAR) */
  private heldFar2 = 16 * 16
  /** dressed avatars allowed now (the governor moves it; -1: not started) */
  private dressCap = -1
  /** the busiest frame drawn since the last choice: draw calls, triangles */
  private peakCalls = 0
  private peakTris = 0

  /** where another player is drawn now (the eye, x y z, and ry), or undefined: not in view */
  poseOf(id: string): { readonly x: number; readonly y: number; readonly z: number; readonly ry: number } | undefined {
    return this.tracked.get(id)
  }

  /** how far in the past the others are drawn (ms: the mean of their tracks; 100 when nobody is in view). Per shot, not per frame */
  viewDelay() {
    let sum = 0
    let n = 0
    for (const s of this.tracked.values()) {
      sum += s.track.delay
      n++
    }
    return n ? sum / n : 100
  }

  /** after each frame is drawn (main): what it cost, for the avatar governor */
  drawn(calls: number, tris: number) {
    if (calls > this.peakCalls) this.peakCalls = calls
    if (tris > this.peakTris) this.peakTris = tris
  }

  /**
   * Smoothly move every remote player toward its latest server position.
   * `players` is the Colyseus MapSchema (anything with forEach works).
   */
  update(
    players: { forEach(cb: (p: PlayerSnapshot, id: string) => void): void },
    selfId: string,
    delta: number
  ) {
    this.frame++
    this.index = 0
    this.boxes = 0
    this.selfId = selfId
    this.now = frameNow()
    this.delta = delta
    this.hasSdk = !!window.Legion?.SDK
    // skins loaded since the last frame go to the GPU (and show from this frame)
    this.skins.flush(this.now)
    // frame-rate independent smoothing
    this.alpha = 1 - Math.exp(-delta * 12)
    this.tags.begin()
    this.cards.begin(this.light)
    this.solids.count = 0
    players.forEach(this.updateOne)
    this.tags.end()
    this.cards.end()

    // forget players that left
    if (this.tracked.size > this.index) {
      for (const [id, s] of this.tracked) {
        if (s.seen !== this.frame) this.remove(id, s)
      }
    }

    if (this.now - this.lastLod > LOD_INTERVAL) {
      this.lastLod = this.now
      this.chooseDressed()
    }

    // only the stand-ins are instances (none at all when everyone near is dressed: no draw call)
    const n = this.boxes
    this.bodies.count = n
    this.bodies.visible = n > 0
    uploadFirst(this.bodies.instanceMatrix, n)
    if (this.bodies.instanceColor) uploadFirst(this.bodies.instanceColor, n)
    uploadFirst(this.walk, n)
    uploadFirst(this.arm, n)
  }

  /**
   * Our blow landed on this player: they flash red at once (their own browser says so a moment later,
   * for everyone). Not while they are still in the hurt cooldown of the last one (it would do nothing).
   */
  struck(id: string) {
    const s = this.tracked.get(id)
    if (!s || this.now - s.hurtFrom < HURT_COOLDOWN_MS) return
    s.struckAt = this.now
  }

  /** other players near holding a light light the ground round them (heldLight.ts; as many as it takes) */
  addHeldLights() {
    this.tracked.forEach(this.addHeldLightOf)
  }

  private addHeldLightOf = (s: Tracked) => {
    if (s.glow && !s.dead && s.seen === this.frame && s.dist < 40 * 40) addHeldLight(s.x, s.y - 0.45, s.z, s.glow, s.x * 0.37 + s.z)
  }

  // class-field arrow so forEach doesn't allocate a closure each frame
  updateOne = (p: PlayerSnapshot, id: string) => {
    if (id === this.selfId || this.index >= MAX_PLAYERS) return

    let s = this.tracked.get(id)
    if (!s) {
      const root = new THREE.Group()
      this.scene.add(root)
      s = {
        x: p.x, y: p.y, z: p.z, ry: p.ry, track: new Track(this.now, p.x, p.y, p.z, p.ry), seen: 0, root, avatar: null, dist: Infinity,
        equipped: '', proportions: '', emote: '', emoteAt: 0, playerId: p.playerId || id, moving: false,
        cell: -1, name: '', glow: 0,
        pose: { speed: 0, pitch: 0, act: 0, swing: 0, crouch: 0, held: '', off: '' },
        struckAt: -1e9, hurtBit: false, hurtShown: false, hurtFrom: -1e9, stepDist: STEP_EVERY - STEP_FIRST,
        skin: 0, skinLook: '\u0000', skinSdk: false, phase: 0,
        held: null, heldId: '', heldAt: null, heldL: null, heldLId: '', heldLAt: null, swingT: 1, lastSwing: -1,
        // (first seen dead: nothing falls apart, they are just not there)
        dead: !!p.dead, revivedAt: -1e9,
        card: -1, cardLook: '\u0000', cardProps: '', cardSdk: false
      }
      this.tracked.set(id, s)
    }
    s.seen = this.frame
    s.playerId = p.playerId || id
    s.glow = Math.max(heldGlow(p.held), heldGlow(p.off))

    const a = this.alpha
    // a new snapshot from the server; then the place to draw, evenly between two snapshots
    if (s.track.changed(p.x, p.y, p.z, p.ry)) s.track.push(this.now, p.x, p.y, p.z, p.ry)
    s.track.sample(this.now, drawn)
    const dx = p.x - drawn.x
    const dy = p.y - drawn.y
    const dz = p.z - drawn.z
    s.moving = dx * dx + dy * dy + dz * dz > 0.0004
    // walking speed (blocks / s, eased) from how far it is drawn moving, and the sneak (eased like the eye's own drop)
    const pose = s.pose
    const walked = Math.hypot(drawn.x - s.x, drawn.z - s.z)
    const run = this.delta > 0 ? walked / this.delta : 0
    pose.speed += (Math.min(8, run) - pose.speed) * a
    pose.crouch += ((p.act ?? 0) & ACT_SNEAK ? 1 - pose.crouch : -pose.crouch) * a
    // the head's tilt arrives 10 times a second like the position: eased, not jumping between them
    pose.pitch += ((p.rx ?? 0) - pose.pitch) * a
    const lift = pose.crouch * SNEAK_DROP
    // the stride (a jump across the map is not a walk)
    if (walked < 1.5) s.phase = (s.phase + walked * STRIDE) % TWO_PI
    s.x = drawn.x
    s.y = drawn.y
    s.z = drawn.z
    s.ry = drawn.ry

    // squared distance to the local camera (for LOD)
    const cx = this.camera.position.x - s.x
    const cy = this.camera.position.y - s.y
    const cz = this.camera.position.z - s.z
    s.dist = cx * cx + cy * cy + cz * cz

    // their body, solid to us when near (not the dead): its feet and height as drawn (lower sneaking)
    if (!p.dead && s.dist < SOLID_NEAR * SOLID_NEAR) {
      const d = this.solids.data
      const k = this.solids.count++ * 4
      d[k] = s.x
      d[k + 1] = s.y - EYE_HEIGHT + lift
      d[k + 2] = s.z
      d[k + 3] = PLAYER_HEIGHT - lift
    }

    // their footsteps when near, in our rhythm: main plays them on what they stand on (nothing in the
    // air or the water). None sneaking or sitting; a jump across the map is not a walk
    if ((p.act ?? 0) & (ACT_SNEAK | ACT_SIT) || walked > 1.5 || s.dist > STEP_NEAR * STEP_NEAR) s.stepDist = STEP_EVERY - STEP_FIRST
    else if ((s.stepDist += walked) >= STEP_EVERY) {
      s.stepDist = 0
      this.onStep?.(s.x, s.y - EYE_HEIGHT, s.z)
    } else if (walked < 0.001) s.stepDist = Math.max(s.stepDist, STEP_EVERY - STEP_FIRST)

    // feet-anchored root carries the rig and the chat bubbles
    s.root.position.set(s.x, s.y - EYE_HEIGHT + lift, s.z)
    s.root.rotation.y = s.ry
    // hurt: red for a moment (their own word, or our blow at once), and their cry from where they are
    const bit = ((p.act ?? 0) & ACT_HURT) !== 0
    if (bit && !s.hurtBit) this.onHurt?.(s.x, s.y - 0.6, s.z)
    s.hurtBit = bit
    const hurt = bit || this.now - s.struckAt < STRUCK_MS
    if (hurt !== s.hurtShown) {
      s.hurtShown = hurt
      if (hurt) s.hurtFrom = this.now
      s.avatar?.setHurt(hurt)
    }
    // a dressed avatar out of view is not drawn (its skeleton is not worked out either)
    ndc.set(s.x, s.y - 0.8, s.z).project(this.camera)
    s.root.visible = s.dist < 9 || (ndc.z < 1 && ndc.x > -1.3 && ndc.x < 1.3 && ndc.y > -1.4 && ndc.y < 1.4)
    // killed: the body falls apart at once (in view, not far), and is not drawn until they are back
    const dead = !!p.dead
    if (dead !== s.dead) {
      s.dead = dead
      if (!dead) s.revivedAt = this.now
      else if (s.root.visible && s.dist < SHATTER_NEAR * SHATTER_NEAR) {
        const r = s.root.position
        this.onShatter?.(r.x, r.y, r.z, s.ry, this.skins.palettes, this.skins.paletteAt(s.skin))
      }
    }
    if (dead || this.now - s.revivedAt < REVIVE_HIDE_MS) s.root.visible = false
    else this.nameTag(s, p)

    // look / emote replication (ids only)
    if (s.avatar) {
      if (p.equipped !== s.equipped || p.proportions !== s.proportions) {
        s.equipped = p.equipped || ''
        s.proportions = p.proportions || ''
        s.avatar.setLook(parseJson(s.equipped), parseJson(s.proportions))
      }
      const emote = p.emote || ''
      const emoteAt = p.emoteAt || 0
      if (emote !== s.emote || emoteAt !== s.emoteAt) {
        s.emote = emote
        s.emoteAt = emoteAt
        if (emote) s.avatar.playEmote(emote, this.now)
        else s.avatar.stopEmote()
      }
      s.avatar.update(this.now, s.moving)
      const far = s.dist >= ANIMATE_FAR * ANIMATE_FAR
      if (s.root.visible && (!far || (this.frame + this.index) % 4 === 0)) {
        pose.act = p.act ?? 0
        pose.swing = p.swing ?? 0
        pose.held = p.held ?? ''
        pose.off = p.off ?? ''
        s.avatar.animate(far ? this.delta * 4 : this.delta, this.now, pose)
      }
    }

    // the stand-in's skin: chosen again when their look changes (or the SDK arrives: their composed look)
    const look = p.equipped || ''
    if (look !== s.skinLook || this.hasSdk !== s.skinSdk) {
      s.skinLook = look
      s.skinSdk = this.hasSdk
      const next = this.skins.take(skinUrls(parseJson(look)))
      this.skins.release(s.skin)
      s.skin = next
    }
    // a real player's card: its look photographed (once for each look), shown whenever they are not dressed
    if (!isBot(s.playerId)) {
      const proportions = p.proportions || ''
      if (look !== s.cardLook || proportions !== s.cardProps || this.hasSdk !== s.cardSdk) {
        s.cardLook = look
        s.cardProps = proportions
        s.cardSdk = this.hasSdk
        const next = this.cards.take(look, proportions, this.hasSdk)
        if (s.card >= 0) this.cards.release(s.card)
        s.card = next
      }
    }
    // not dressed (yet): the stand-in, feet on the ground under their eye (a dressed one is drawn instead)
    const standIn = !(s.avatar && s.avatar.model)
    const act = p.act ?? 0
    if (standIn) {
      // the arm's swing, as the dressed rig's: once for each new swing the server counts, over and over mining
      const swing = p.swing ?? 0
      if (swing !== s.lastSwing) {
        if (s.lastSwing >= 0) s.swingT = 0
        s.lastSwing = swing
      }
      if (act & ACT_MINE && s.swingT >= 1) s.swingT = 0
      if (s.swingT < 1) s.swingT = Math.min(1, s.swingT + this.delta / SWING_SECS)
    }
    if (standIn && s.root.visible && s.card >= 0 && this.cards.ready(s.card)) {
      // their card (their own avatar's picture), and what they hold in front of it
      const r = s.root.position
      const walk = act & ACT_SIT ? 0 : pose.speed
      this.cards.add(s.card, r.x, r.y, r.z, s.ry, this.camera.position.x, this.camera.position.z, walk, s.phase, 1 - pose.crouch * CROUCH_SQUASH, s.hurtShown)
      const held = p.held ?? ''
      const off = p.off ?? ''
      const sw = s.swingT < 1 ? Math.sin(Math.sqrt(s.swingT) * Math.PI) : 0
      const squash = 1 - pose.crouch * CROUCH_SQUASH
      this.holdStandIn(s, false, held, rightArm(act, held, off, sw), squash)
      this.holdStandIn(s, true, off, leftArm(act, off), squash)
    } else if (standIn && s.root.visible) {
      const k = this.boxes++
      const squash = 1 - pose.crouch * CROUCH_SQUASH
      dummy.position.copy(s.root.position)
      dummy.rotation.set(0, s.ry, 0)
      dummy.scale.set(1, squash, 1)
      dummy.updateMatrix()
      this.bodies.setMatrixAt(k, dummy.matrix)
      this.bodies.setColorAt(k, s.hurtShown ? HURT_TINT : WHITE)
      const w = this.walk.array as Float32Array
      const walk = act & ACT_SIT ? 0 : Math.min(1, pose.speed / FULL_SWING_SPEED) * (act & ACT_SPRINT ? 1.25 : 1)
      w[k * 4] = s.phase
      w[k * 4 + 1] = walk
      w[k * 4 + 2] = this.skins.cell(s.skin)
      // the head bows down for a look down (pitch is up +)
      w[k * 4 + 3] = -Math.max(-1.2, Math.min(1.2, pose.pitch))
      // the right arm: a little forwards holding something, up and across in a swing (the walk's own
      // swing is the shader's), and what it holds in its fist
      const held = p.held ?? ''
      const off = p.off ?? ''
      const sw = s.swingT < 1 ? Math.sin(Math.sqrt(s.swingT) * Math.PI) : 0
      const move = rightArm(act, held, off, sw)
      const moveL = leftArm(act, off)
      const arms = this.arm.array as Float32Array
      arms[k * 2] = move
      arms[k * 2 + 1] = moveL
      this.holdStandIn(s, false, held, Math.sin(s.phase) * ARM_WALK * walk + move, squash)
      this.holdStandIn(s, true, off, Math.sin(s.phase) * ARM_WALK_L * walk + moveL, squash)
    } else {
      if (s.held) s.held.visible = false
      if (s.heldL) s.heldL.visible = false
    }

    this.index++
  }

  /**
   * A stand-in's held item: the dressed rig's own mesh for it (shared geometry and material), in the fist
   * of the right arm (or the left: the off hand) as the shader turns it (arm: radians about the shoulder;
   * squash: a sneak's). A shield keeps facing forwards whatever the arm does (held up, it covers the chest;
   * turned with the arm it showed the sky its face). Near ones only (HELD_FAR); the mesh is made the first
   * time they hold anything, then reused.
   */
  private holdStandIn(s: Tracked, left: boolean, id: string, arm: number, squash: number) {
    const model = id && s.dist < this.heldFar2 ? heldModelFor(id) : null
    let mesh = left ? s.heldL : s.held
    if (!model) {
      if (mesh) mesh.visible = false
      return
    }
    let at = left ? s.heldLAt : s.heldAt
    if (!mesh || !at) {
      mesh = new THREE.Mesh(model.mesh.geometry, model.mesh.material)
      at = new THREE.Matrix4()
      mesh.matrixAutoUpdate = false
      s.root.add(mesh)
      if (left) {
        s.heldL = mesh
        s.heldLAt = at
        s.heldLId = ''
      } else {
        s.held = mesh
        s.heldAt = at
        s.heldId = ''
      }
    }
    if (id !== (left ? s.heldLId : s.heldId)) {
      if (left) s.heldLId = id
      else s.heldId = id
      mesh.geometry = model.mesh.geometry
      mesh.material = model.mesh.material
      placeHeld(placer, model, id, !left)
      placer.updateMatrix()
      at.multiplyMatrices(rigScale, placer.matrix)
    }
    mesh.visible = true
    armTurn.makeRotationX(arm)
    const h = left ? LEFT_HINGE : RIGHT_HINGE
    mesh.matrix.makeTranslation(h[0], h[1] * squash, h[2]).multiply(armTurn).multiply(fistDown)
    if (id === 'shield') mesh.matrix.multiply(armBack.makeRotationX(-arm))
    mesh.matrix.multiply(at)
  }

  /** the name over a player's head (the GPU places, sizes and fades it) */
  private nameTag(s: Tracked, p: PlayerSnapshot) {
    const name = p.displayName || p.username || ''
    if (name !== s.name) {
      s.name = name
      if (!name) {
        this.tags.release(s.cell)
        s.cell = -1
      } else if (s.cell < 0) s.cell = this.tags.take(name)
      else this.tags.rename(s.cell, name)
    }
    if (s.cell < 0 || s.dist >= NAME_FAR * NAME_FAR) return
    // above the avatar's own head (tall, big-headed or hatted avatars reach above the usual height)
    let y = s.y + NAME_UP
    const top = s.avatar?.root.visible ? s.avatar.measureTop(this.now) : s.card >= 0 && this.cards.ready(s.card) ? this.cards.top(s.card) : 0
    if (top > 0) y = Math.max(y, s.root.position.y + top + 0.22)
    this.tags.add(s.cell, s.x, y, s.z)
  }

  /** The nearest players inside the view distance get a real avatar, as many as the budgets allow. */
  private chooseDressed() {
    const preset = quality.get()
    const base = quality.dressedNow(this.now)
    const hard = HARD_MAX[preset.name]
    this.heldFar2 = HELD_FAR[preset.name] * HELD_FAR[preset.name]
    if (this.dressCap < 0) this.dressCap = base
    let wearing = 0
    for (const s of this.tracked.values()) if (s.avatar) wearing++
    const calls = this.peakCalls
    const tris = this.peakTris
    this.peakCalls = this.peakTris = 0
    const triBudget = TRI_BUDGET[preset.name]
    // a phone that stayed slow (quality.dressedNow): one fewer a second, not all at once (each comes back
    // with a rig to build)
    if (base === 0) this.dressCap = Math.max(0, Math.min(this.dressCap, wearing) - 1)
    else if (calls > CALL_BUDGET * 0.92 || tris > triBudget * 0.92 || quality.fps < 45) this.dressCap = Math.max(Math.min(base, 2), this.dressCap - 1)
    else if (calls < CALL_BUDGET - 14 && tris < triBudget * 0.8 && quality.fps >= 55 && wearing >= this.dressCap) this.dressCap = Math.min(hard, this.dressCap + 1)
    else if (this.dressCap === 0) this.dressCap = Math.min(base, 2)
    const dressed = this.dressCap
    // as far as the world is drawn (the chunks in view), not a shorter avatar range
    const range = Math.max(preset.avatarDistance, preset.renderDistance * 16)
    const maxDist = range * range
    // building a rig is the costly part: at most one new avatar per second
    let built = 0
    const list = this.byDistance
    list.length = 0
    for (const s of this.tracked.values()) list.push(s)
    // (the user, 2026-12-15: players in their real avatars) real players first, nearest first; a match's bots
    // (no look of their own) only with what is left
    list.sort(byDressOrder)
    for (let i = 0; i < list.length; i++) {
      const s = list[i]
      // (a bot has no look of its own: its stand-in is its own avatar's body in the built-in skin, and the
      // slot goes to a real player)
      const want = i < dressed && s.dist <= maxDist * 1.2 && !isBot(s.playerId)
      if (want && !s.avatar && built < 1) {
        built++
        s.avatar = new RemoteAvatar(s.root)
        s.equipped = ''
        s.proportions = ''
        s.emote = ''
      } else if (!want && s.avatar && (dressed === 0 || i >= dressed + 1 || s.dist > maxDist * 1.5)) {
        // hysteresis: only undress when clearly out of range (a preset without avatars undresses everyone)
        s.avatar.dispose()
        s.avatar = null
      }
    }
  }

  /** Chat: bubble above the sender's head (keyed by Boxity account id). */
  showChat(m: LegionChatMessage) {
    const wanted = `legion_${m.userId}`
    for (const s of this.tracked.values()) {
      if (s.playerId === wanted || s.playerId === m.userId) {
        boxity.attachBubble(THREE, s.root, m)
        return
      }
    }
  }

  /** a world chat line over the speaker's head (session id; Boxity draws the bubble) */
  showLine(sessionId: string, name: string, text: string) {
    const s = this.tracked.get(sessionId)
    if (!s) return
    boxity.attachBubble(THREE, s.root, { userId: '', username: name, text, isGif: false, at: Date.now(), isLocalPlayer: false })
  }

  /** how far along the ray the last pick hit (blocks) */
  pickedDistance = Infinity

  /** the player whose body (a box round where they are drawn) the ray hits first within maxDistance; null none */
  pick(ray: THREE.Ray, maxDistance: number): string | null {
    let best: string | null = null
    let bestD = maxDistance
    for (const [id, s] of this.tracked) {
      const feet = s.y - EYE_HEIGHT
      pickBox.min.set(s.x - 0.4, feet, s.z - 0.4)
      pickBox.max.set(s.x + 0.4, feet + 1.9, s.z + 0.4)
      if (!ray.intersectBox(pickBox, pickHit)) continue
      const d = pickHit.distanceTo(ray.origin)
      if (d < bestD) {
        bestD = d
        best = id
      }
    }
    this.pickedDistance = best ? bestD : Infinity
    return best
  }

  /**
   * Touch: another player close to the crosshair (within about 25 degrees, in reach, nothing solid in
   * between) counts as aimed at, as monsters do: aiming at someone on the move by dragging is hard.
   * Sets pickedDistance like pick().
   */
  pickNear(ray: THREE.Ray, maxDistance: number, solidAt: (x: number, y: number, z: number) => boolean): string | null {
    const o = ray.origin
    const d = ray.direction
    let best: string | null = null
    let bestCos = 0.906
    let bestD = Infinity
    for (const [id, s] of this.tracked) {
      const tx = s.x - o.x
      // the middle of the body
      const ty = s.y - EYE_HEIGHT + 0.95 - o.y
      const tz = s.z - o.z
      const dist = Math.hypot(tx, ty, tz)
      if (dist > maxDistance + 0.4 || dist < 0.01) continue
      const cos = (tx * d.x + ty * d.y + tz * d.z) / dist
      if (cos < bestCos) continue
      let clear = true
      for (let k = 0.5; k < dist - 0.4 && clear; k += 0.5) {
        const f = k / dist
        if (solidAt(Math.floor(o.x + tx * f), Math.floor(o.y + ty * f), Math.floor(o.z + tz * f))) clear = false
      }
      if (!clear) continue
      bestCos = cos
      best = id
      bestD = dist
    }
    this.pickedDistance = best ? bestD : Infinity
    return best
  }

  private remove(id: string, s: Tracked) {
    s.avatar?.dispose()
    if (s.card >= 0) this.cards.release(s.card)
    this.tags.release(s.cell)
    this.skins.release(s.skin)
    this.scene.remove(s.root)
    this.tracked.delete(id)
  }

  clear() {
    for (const [id, s] of this.tracked) this.remove(id, s)
    this.solids.count = 0
    this.bodies.count = 0
    this.bodies.visible = false
    this.tags.begin()
    this.tags.end()
  }

  dispose() {
    this.clear()
    this.bodies.parent?.remove(this.bodies)
    this.bodies.geometry.dispose()
    ;(this.bodies.material as THREE.Material).dispose()
    this.bodies.dispose()
    this.skins.dispose()
    this.tags.dispose()
    this.cards.dispose()
  }
}
