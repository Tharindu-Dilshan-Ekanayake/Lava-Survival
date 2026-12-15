/**
 * The third-person view, in Lava Survival's lobby: the player sees their own avatar, from behind and a
 * little above, while they wait there (the user, 2026-12-14); the arena is played in first person.
 *
 * The game's camera stays at the eye: aiming, hearing (the listener rides on it), what is near, the
 * terrain's culling, all as before. The frame is drawn from a second camera (this.camera): back along
 * the view from a point a little over the eye and a little to the right (over the shoulder: the avatar
 * stands left of the middle, out of the way of what the player aims at), pulled in short of a block in
 * the way. It looks the same way as the eye, so the crosshair is moved to where the eye's aim really
 * lands (the first block within reach), as seen from there: what it covers is what a click hits.
 *
 * The avatar is the player's own look (RemoteAvatar: their equipped items and proportions, as others
 * see them), at the body, walking, looking up and down, sneaking, swinging, holding what they hold,
 * red when hurt. It is made the first time the view comes on. Cost while on: the avatar's few draw
 * calls and two short marches through the blocks a frame; nothing allocated per frame. Off: nothing.
 */
import * as THREE from 'three'
import { RemoteAvatar, type AvatarPose } from '../bloxity/avatar'
import { boxity } from '../bloxity'
import { ACT_HURT, ACT_SNEAK } from '../../../server/src/sim/constants.ts'

/** how far back from the eye the camera sits, how far over it and how far to the right (blocks) */
const BACK = 4.2
const RISE = 0.45
const SIDE = 0.75
/** screens narrower than this (width / height) get the narrow framing, fully on a phone upright */
const WIDE = 1.6
const NARROW_BACK = 0.45
const NARROW_RISE = 0.45
const NARROW_SIDE = 0.45
/** a block in the way: the camera stops this far short of it */
const PAD = 0.3
/** the marches' steps (blocks) */
const STEP = 0.15
const AIM_STEP = 0.1
/** how fast the camera goes out (on) and comes back to the eye (off), per second */
const EASE_OUT = 5
const EASE_IN = 9
/** nearer than this (a tight spot) the avatar would fill the view: not drawn */
const NEAR_HIDE = 1.1
/** the crosshair: where the eye's aim meets a block within this far (else this far along it) */
const AIM = 5

/** what the avatar needs of the player each frame (main fills one in place) */
export type SelfState = {
  /** the feet */
  x: number
  y: number
  z: number
  /** horizontal speed (blocks / s) */
  speed: number
  /** ACT_* flags and the swing counter, as sent to the others */
  act: number
  swing: number
  held: string
  off: string
  alive: boolean
}

/**
 * the window's size, read when it changes: reading innerWidth every frame made the browser lay the page
 * out at once whenever the page had changed (40 ms on a slow phone as a round began)
 */
let viewW = innerWidth
let viewH = innerHeight
addEventListener('resize', () => {
  viewW = innerWidth
  viewH = innerHeight
})

const dir = new THREE.Vector3()
const pivot = new THREE.Vector3()
const back = new THREE.Vector3()
const aim = new THREE.Vector3()

export default class ThirdPerson {
  /** the camera the frame is drawn from while the view is on */
  readonly camera = new THREE.PerspectiveCamera()
  /** drawn from this.camera this frame (coming in and going out included) */
  active = false
  private readonly root = new THREE.Group()
  private avatar: RemoteAvatar | null = null
  private lookKey = ''
  /** 0..1: how far out the camera is */
  private out = 0
  /** how far back the blocks let it go (in at once, out again gently) */
  private room = BACK
  private readonly pose: AvatarPose = { speed: 0, pitch: 0, act: 0, swing: 0, crouch: 0, held: '', off: '' }
  private hurt = false
  private crossX = 0
  private crossY = 0

  constructor(
    scene: THREE.Scene,
    private readonly eye: THREE.PerspectiveCamera,
    /** a block that stops the camera and the aim (solid or opaque) */
    private readonly blocked: (x: number, y: number, z: number) => boolean,
    private readonly crossHair: HTMLElement
  ) {
    this.root.visible = false
    scene.add(this.root)
    boxity.onAvatar.on(() => this.avatar && this.dress())
    boxity.onProportions.on(() => this.avatar && this.dress())
  }

  /** the player's own look on the avatar (made the first time the view comes on) */
  private dress() {
    const equipped = boxity.getEquipped()
    const proportions = boxity.getProportions()
    const key = JSON.stringify([equipped, proportions])
    if (this.avatar && key === this.lookKey) return
    this.lookKey = key
    this.avatar ??= new RemoteAvatar(this.root)
    this.avatar.setLook(equipped, proportions)
  }

  /**
   * Each frame once the eye is placed, before the frame is drawn: on (the lobby) or not, and the
   * player's body. Returns the camera to draw the frame with (the eye's own when the view is off).
   */
  update(dt: number, now: number, on: boolean, s: SelfState): THREE.PerspectiveCamera {
    const goal = on ? 1 : 0
    this.out += (goal - this.out) * (1 - Math.exp(-dt * (on ? EASE_OUT : EASE_IN)))
    if (Math.abs(goal - this.out) < 0.01) this.out = goal
    if (this.out === 0) {
      if (this.active) this.stop()
      return this.eye
    }
    this.active = true
    if (!this.avatar) this.dress()
    const eye = this.eye
    const e = eye.position
    eye.getWorldDirection(dir)

    // the camera: from a little over the eye (from the eye itself under a low ceiling), back along the
    // view and a little to the right, short of the first block in the way
    // (a narrow screen, a phone upright: further back, higher and less to the side, so the avatar fits
    // and stays clear of the crosshair)
    const narrow = 1 - Math.min(1, eye.aspect / WIDE)
    const backBy = BACK * (1 + NARROW_BACK * narrow)
    const side = SIDE * (1 - NARROW_SIDE * narrow)
    pivot.copy(e)
    pivot.y += (RISE + NARROW_RISE * narrow) * this.out
    if (this.blocked(pivot.x, pivot.y, pivot.z)) pivot.copy(e)
    // (the view's right, level: from the yaw when looking straight up or down)
    const flat = Math.hypot(dir.x, dir.z)
    const yaw = flat > 1e-4 ? Math.atan2(dir.x, dir.z) : eye.rotation.y + Math.PI
    back.set(-dir.x * backBy - Math.cos(yaw) * side, -dir.y * backBy, -dir.z * backBy + Math.sin(yaw) * side)
    const want = back.length() * this.out
    back.normalize()
    let free = want
    for (let d = STEP; d < want + PAD; d += STEP) {
      if (this.blocked(pivot.x + back.x * d, pivot.y + back.y * d, pivot.z + back.z * d)) {
        free = Math.max(0, d - PAD)
        break
      }
    }
    this.room = free < this.room ? free : this.room + (free - this.room) * (1 - Math.exp(-dt * 3))
    const dist = Math.min(this.room, want)
    const cam = this.camera
    cam.position.copy(pivot).addScaledVector(back, dist)
    cam.quaternion.copy(eye.quaternion)
    if (cam.fov !== eye.fov || cam.aspect !== eye.aspect || cam.near !== eye.near || cam.far !== eye.far) {
      cam.fov = eye.fov
      cam.aspect = eye.aspect
      cam.near = eye.near
      cam.far = eye.far
      cam.updateProjectionMatrix()
    }
    cam.updateMatrixWorld()

    // the avatar where the body is, facing the way the player looks
    const shown = s.alive && dist > NEAR_HIDE
    this.root.visible = shown
    const av = this.avatar
    if (av) {
      this.root.position.set(s.x, s.y, s.z)
      this.root.rotation.y = yaw
      const p = this.pose
      p.speed = s.speed
      p.pitch = Math.asin(Math.max(-1, Math.min(1, dir.y)))
      p.act = s.act
      p.swing = s.swing
      p.crouch += ((s.act & ACT_SNEAK ? 1 : 0) - p.crouch) * (1 - Math.exp(-dt * 14))
      p.held = s.held
      p.off = s.off
      av.update(now, s.speed > 0.1)
      if (shown) av.animate(dt, now, p)
      const hurt = (s.act & ACT_HURT) !== 0
      if (hurt !== this.hurt) {
        this.hurt = hurt
        av.setHurt(hurt)
      }
    }

    // the crosshair: over where the eye's aim lands (the first block within reach), seen from here
    let t = AIM
    for (let d = AIM_STEP; d < AIM; d += AIM_STEP) {
      if (this.blocked(e.x + dir.x * d, e.y + dir.y * d, e.z + dir.z * d)) {
        t = d
        break
      }
    }
    aim.copy(e).addScaledVector(dir, t).project(cam)
    const x = Math.round(aim.x * viewW * 0.5)
    const y = Math.round(-aim.y * viewH * 0.5)
    if (x !== this.crossX || y !== this.crossY) {
      this.crossX = x
      this.crossY = y
      this.crossHair.style.translate = `${x}px ${y}px`
    }
    return cam
  }

  /** back at the eye: the avatar away, the crosshair in the middle again */
  private stop() {
    this.active = false
    this.root.visible = false
    this.crossX = this.crossY = 0
    this.crossHair.style.translate = ''
  }
}
