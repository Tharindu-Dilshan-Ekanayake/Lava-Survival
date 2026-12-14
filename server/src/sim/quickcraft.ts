/**
 * Quick Craft (Lava Survival): one tap makes a crafting table, or the best pickaxe, axe or sword the
 * player can pay for, straight from the inventory. No grid and no table: logs turn into planks and
 * planks into sticks on the way, as many as the craft needs. The costs are the game's own recipes
 * (content/data: a stone pickaxe is still 3 cobblestone and 2 sticks), only the steps are skipped.
 *
 * Shared by the browser (the buttons, and the craft predicted at once) and the server (inventory op
 * 'quick', checked and done there; only in Lava Survival rooms: InvContext.quickCraft).
 */
import type Inventory from './inventory.ts'
import type { ItemStack, Slots } from './inventory.ts'
import { resolveIngredient } from './content/index.ts'
import { TOOL_TIERS } from './content/data/tools.ts'
import { RECIPE_BY_ID } from './crafting.ts'
import { BOOK, countItems } from './recipebook.ts'

export const QUICK_KINDS = ['table', 'pickaxe', 'axe', 'sword'] as const
export type QuickKind = (typeof QUICK_KINDS)[number]
type ToolKind = Exclude<QuickKind, 'table'>
const TOOL_KINDS: ToolKind[] = ['pickaxe', 'axe', 'sword']
/** the tiers a tool button makes, best first (the classic four) */
const QUICK_TIERS = ['diamond', 'iron', 'stone', 'wooden']
const TABLE = 'crafting_table'
const STICK = 'stick'

const PLANKS = resolveIngredient('#planks')
const PLANK_SET = new Set(PLANKS)
/** a log (or its wood, stripped or not) -> the planks it makes and how many (the planks recipes) */
const FROM_LOG = new Map<string, [string, number]>()
for (const p of PLANKS) {
  const r = RECIPE_BY_ID.get(p)
  if (r && 'shapeless' in r && r.shapeless.length === 1) for (const src of r.shapeless[0]) FROM_LOG.set(src, [p, r.result.count])
}
const LOGS = [...FROM_LOG.keys()]
/** planned with the fewest planks a log makes (every wood makes 4) */
const LOG_YIELD = Math.max(1, Math.min(...[...FROM_LOG.values()].map(v => v[1])))
const STICK_YIELD = RECIPE_BY_ID.get(STICK)?.result.count ?? 4
/** what each recipe takes (the Recipe Book's list: per craft, how many of which items) */
const NEEDS = new Map(BOOK.filter(e => e.kind === 'crafting').map(e => [e.id, e.needs]))
const STICK_PLANKS = NEEDS.get(STICK)?.reduce((n, need) => n + need.count, 0) ?? 2
/** a tool's tier level by its id's prefix (wooden 1, stone 2, iron 3, diamond 4; golden, copper ... too) */
const LEVEL = new Map(TOOL_TIERS.map(t => [t.prefix, t.level]))

const toolId = (prefix: string, kind: ToolKind) => `${prefix}_${kind}`
/** every item a quick button may make */
export const QUICK_IDS = new Set([TABLE, ...QUICK_TIERS.flatMap(p => TOOL_KINDS.map(k => toolId(p, k)))])

const sumOf = (counts: Map<string, number>, ids: Iterable<string>) => {
  let n = 0
  for (const id of ids) n += counts.get(id) ?? 0
  return n
}

type Plan = {
  /** straight from the recipe: planks and sticks, then everything else (cobblestone, ingots, diamonds) */
  planks: number
  sticks: number
  other: { options: string[]; count: number }[]
  /** made on the way */
  stickCrafts: number
  logs: number
}

/** how a craft of `id` is paid from these counts (logs into planks, planks into sticks); null: it can't be */
const planFor = (id: string, counts: Map<string, number>): Plan | null => {
  const needs = NEEDS.get(id)
  if (!needs) return null
  let planks = 0
  let sticks = 0
  const other: Plan['other'] = []
  for (const n of needs) {
    if (n.options.length === 1 && n.options[0] === STICK) sticks += n.count
    else if (n.options.every(o => PLANK_SET.has(o))) planks += n.count
    else {
      if (sumOf(counts, n.options) < n.count) return null
      other.push(n)
    }
  }
  const stickCrafts = Math.ceil(Math.max(0, sticks - (counts.get(STICK) ?? 0)) / STICK_YIELD)
  const logs = Math.ceil(Math.max(0, planks + stickCrafts * STICK_PLANKS - sumOf(counts, PLANKS)) / LOG_YIELD)
  if (sumOf(counts, LOGS) < logs) return null
  return { planks, sticks, other, stickCrafts, logs }
}

/** take `count` from any of these items (the ones there are most of first) */
const takeAny = (inv: Inventory, options: readonly string[], count: number) => {
  let left = count
  const order = options.map(id => [id, inv.count(id)] as const).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])
  for (const [id, n] of order) {
    if (left <= 0) break
    const k = Math.min(n, left)
    inv.remove(id, k)
    left -= k
  }
  return count - left
}

/**
 * Make `id` from the inventory's own slots. Everything is taken first, then only what is left over of
 * the planks and sticks made on the way goes back in, with the new item: whatever does not fit then
 * goes to `spill` (the server drops it at the player's feet). False, changing nothing, when it can't
 * be paid for or is not a quick item.
 */
export const quickCraft = (inv: Inventory, id: string, spill?: (stacks: ItemStack[]) => void): boolean => {
  if (typeof id !== 'string' || !QUICK_IDS.has(id)) return false
  const plan = planFor(id, countItems(inv.slots))
  if (!plan) return false
  for (const n of plan.other) takeAny(inv, n.options, n.count)
  // sticks: those there, then made from planks; planks: those there, then made from logs
  const sticksUsed = Math.min(inv.count(STICK), plan.sticks)
  if (sticksUsed) inv.remove(STICK, sticksUsed)
  const sticksSpare = plan.stickCrafts * STICK_YIELD - (plan.sticks - sticksUsed)
  const planksWanted = plan.planks + plan.stickCrafts * STICK_PLANKS
  let planksShort = planksWanted - takeAny(inv, PLANKS, planksWanted)
  const made = new Map<string, number>()
  while (planksShort > 0) {
    let log = ''
    let most = 0
    for (const l of LOGS) {
      const n = inv.count(l)
      if (n > most) {
        most = n
        log = l
      }
    }
    if (!log) break // (never: the plan counted the logs)
    inv.remove(log, 1)
    const [p, n] = FROM_LOG.get(log)!
    const used = Math.min(n, planksShort)
    planksShort -= used
    if (n > used) made.set(p, (made.get(p) ?? 0) + n - used)
  }
  const over: ItemStack[] = []
  const put = (item: string, count: number) => {
    if (count <= 0) return
    const left = inv.add(item, count)
    if (left > 0) over.push({ id: item, count: left })
  }
  put(id, 1)
  for (const [p, n] of made) put(p, n)
  put(STICK, sticksSpare)
  if (over.length) spill?.(over)
  return true
}

export type QuickChoice = {
  kind: QuickKind
  /** what the button makes now (or, when it can't, the next one up, greyed) */
  id: string
  /** it can be made right now */
  can: boolean
  /** nothing better to make: the player carries this tier or a better one */
  done: boolean
  /** its recipe, for the button: [an item that stands for each ingredient, how many] */
  needs: [string, number][]
}

/** the best tier of a tool kind the player carries (0: none) */
const carried = (counts: Map<string, number>, kind: ToolKind) => {
  let best = 0
  for (const [prefix, level] of LEVEL) if (level > best && (counts.get(toolId(prefix, kind)) ?? 0) > 0) best = level
  return best
}

const needsOf = (id: string): [string, number][] =>
  (NEEDS.get(id) ?? []).map(n => [n.options.every(o => PLANK_SET.has(o)) ? 'oak_planks' : n.options[0], n.count] as [string, number])

/** what each quick button makes for these slots: the table, then the best pickaxe, axe and sword to be had */
export const quickChoices = (slots: Slots): QuickChoice[] => {
  const counts = countItems(slots)
  const out: QuickChoice[] = [{ kind: 'table', id: TABLE, can: !!planFor(TABLE, counts), done: false, needs: needsOf(TABLE) }]
  for (const kind of TOOL_KINDS) {
    const have = carried(counts, kind)
    // better than what is carried, the best that can be paid for
    let id = QUICK_TIERS.map(p => toolId(p, kind)).find((t, i) => (LEVEL.get(QUICK_TIERS[i]) ?? 0) > have && planFor(t, counts))
    let can = !!id
    // none: the next tier up, to show what to gather for it
    if (!id) {
      const up = [...QUICK_TIERS].reverse().find(p => (LEVEL.get(p) ?? 0) > have)
      id = toolId(up ?? QUICK_TIERS[0], kind)
      can = false
    }
    out.push({ kind, id, can, done: !can && (LEVEL.get(QUICK_TIERS[0]) ?? 0) <= have, needs: needsOf(id) })
  }
  return out
}
