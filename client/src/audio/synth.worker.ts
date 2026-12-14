/**
 * Sound synthesis off the main thread: the block sounds (sfx.ts) and the effects (effects.ts) are
 * plain sample math, so they are made here and their samples sent back (transferred, not copied).
 * On a slow phone one effect took longer than a frame; made in idle time on the main thread they
 * stalled play when the game started before they were all done.
 */
import { makeEffect, type EffectName } from './effects'
import { makeBreak, makeHit, makeStep, type StepKind } from './sfx'

/** a block placed or dug at (hit), breaking, a footstep: per kind of material; an effect */
export type SynthJob = { id: number } & (
  | { kind: 'hit'; material: StepKind; variant: number }
  | { kind: 'break'; material: StepKind; variant: number }
  | { kind: 'step'; material: StepKind; variant: number }
  | { kind: 'effect'; name: EffectName }
)
/** minRate: the lowest buffer rate the real context takes (0: any; an old Safari's 22.05 kHz) */
export type SynthRequest = { sampleRate: number; minRate: number; jobs: SynthJob[] }
/** rate: the samples' own (block sounds are made at a lower one than the context's) */
export type SynthResult = { id: number; samples: Float32Array<ArrayBuffer>; rate: number }

/**
 * what the recipes use of an AudioContext: its rate and plain one-channel buffers, refusing a rate
 * the real one would (the samples go into one of its buffers at that rate)
 */
const fakeContext = (sampleRate: number, minRate: number) =>
  ({
    sampleRate,
    createBuffer: (_channels: number, length: number, rate: number) => {
      if (rate < minRate) throw new RangeError(`sample rate ${rate} under ${minRate}`)
      const data = new Float32Array(length)
      return { getChannelData: () => data, sampleRate: rate }
    }
  }) as unknown as BaseAudioContext

self.onmessage = (e: MessageEvent<SynthRequest>) => {
  const ctx = fakeContext(e.data.sampleRate, e.data.minRate)
  for (const job of e.data.jobs) {
    const buf =
      job.kind === 'hit'
        ? makeHit(ctx, job.material, job.variant)
        : job.kind === 'break'
          ? makeBreak(ctx, job.material, job.variant)
          : job.kind === 'step'
            ? makeStep(ctx, job.material, job.variant)
            : makeEffect(ctx, job.name)
    const samples = buf.getChannelData(0)
    ;(self as unknown as Worker).postMessage({ id: job.id, samples, rate: buf.sampleRate } satisfies SynthResult, [samples.buffer])
  }
}
