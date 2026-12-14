import Inventory, { HOTBAR_SIZE, INVENTORY_SIZE, type InvOp, type Slots } from '../../inventory'
import { getItem } from '../../items'
import { matchRecipe } from '../../crafting'
import { renderSlot } from '../hotbar'
import RecipeBook from '../recipebook'
import CreativePane from '../creative'
import { QUICK_KINDS, quickChoices } from '../../../../server/src/sim/quickcraft.ts'

/**
 * Inventory screen (E) with a 2x2 crafting grid, or the crafting table
 * screen with 3x3. Java mouse rules: left = whole stack, right = one / half,
 * shift-click = quick move, click the result to craft (shift = craft all).
 * The Recipe Book (button next to the grid) lays known recipes into the grid.
 * Left of the 2x2 grid: the armour slots (head, chest, legs, feet) and the off hand; empty ones show
 * a faint outline of what goes there. Shift-click puts armour on (a shield into the off hand).
 * Lava Survival: Quick Craft on top (shown only in a match: body.lava-mode): one tap makes a crafting
 * table or the best pickaxe, axe or sword the inventory pays for (sim/quickcraft.ts); a button that
 * can't shows what its next tier takes, greyed.
 */

/** empty equipment slots show a faint picture of what goes there */
const EQUIP_HINTS = ['leather_helmet', 'leather_chestplate', 'leather_leggings', 'leather_boots', 'shield']
const EQUIP_TITLES = ['Head', 'Chest', 'Legs', 'Feet', 'Off hand']
export default class InventoryScreen {
  constructor(inventory: Inventory, ops: (op: InvOp) => void) {
    this.inventory = inventory
    this.ops = ops
    this.root.className = 'inv-screen hidden'
    this.root.innerHTML = `
      <div class="quick-craft">
        <div class="inv-title">Quick Craft</div>
        <div class="qc-row"></div>
      </div>
      <div class="inv-title" id="inv-title">Crafting</div>
      <div class="inv-craft">
        <div class="inv-equip" id="inv-equip"><div class="inv-grid armor-grid" id="armor-grid"></div></div>
        <button class="rb-toggle" title="Recipe Book">Recipes</button>
        <div class="inv-grid craft-grid" id="craft-grid"></div>
        <div class="inv-arrow">➡</div>
        <div class="item result" id="craft-result"></div>
      </div>
      <div class="inv-title">Inventory</div>
      <div class="inv-grid main-grid" id="main-grid"></div>
      <div class="inv-grid hotbar-grid" id="hotbar-grid"></div>`
    this.book = new RecipeBook(inventory, ops)
    this.root.appendChild(this.book.root)
    // creative worlds: every item, in place of the crafting grid
    this.creative = new CreativePane(inventory, ops)
    this.root.querySelector('.inv-craft')!.after(this.creative.root)
    // Quick Craft: a button per kind (what it makes is filled in by render)
    const qcRow = this.root.querySelector('.qc-row') as HTMLElement
    for (const kind of QUICK_KINDS) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'qc-btn'
      b.dataset.kind = kind
      b.innerHTML = '<img class="icon" alt=""><span class="qc-name"></span><span class="qc-cost"></span>'
      b.addEventListener('mousedown', e => {
        e.preventDefault()
        const id = b.dataset.id
        if (id && b.classList.contains('can')) this.ops({ op: 'quick', id })
      })
      qcRow.appendChild(b)
      this.qcEls.push(b)
    }
    this.root.querySelector('.rb-toggle')!.addEventListener('mousedown', e => {
      e.preventDefault()
      this.book.toggle()
    })
    document.body.appendChild(this.root)
    this.cursorEl.className = 'item cursor-stack hidden'
    document.body.appendChild(this.cursorEl)

    this.craftGrid = this.root.querySelector('#craft-grid') as HTMLElement
    this.mainGrid = this.root.querySelector('#main-grid') as HTMLElement
    this.hotbarGrid = this.root.querySelector('#hotbar-grid') as HTMLElement
    this.result = this.root.querySelector('#craft-result') as HTMLElement
    this.title = this.root.querySelector('#inv-title') as HTMLElement

    this.equipBox = this.root.querySelector('#inv-equip') as HTMLElement
    const armorGrid = this.root.querySelector('#armor-grid') as HTMLElement
    for (let i = 0; i < 5; i++) {
      const el = document.createElement('div')
      el.className = `item equip-slot${i === 4 ? ' off-slot' : ''}`
      el.title = EQUIP_TITLES[i]
      const hint = document.createElement('div')
      hint.className = 'equip-hint'
      const icon = getItem(EQUIP_HINTS[i])?.icon
      if (icon) hint.style.backgroundImage = `url(${icon})`
      el.appendChild(hint)
      el.addEventListener('mousedown', e => {
        e.preventDefault()
        if (e.shiftKey) this.ops({ op: 'shift', space: 'equip', i })
        else this.ops({ op: 'click', space: 'equip', i, right: e.button === 2 })
      })
      this.equipEls[i] = el
      if (i < 4) armorGrid.appendChild(el)
      else this.equipBox.appendChild(el)
    }
    for (let i = HOTBAR_SIZE; i < INVENTORY_SIZE; i++) this.mainGrid.appendChild(this.slotEl(inventory.slots, i))
    for (let i = 0; i < HOTBAR_SIZE; i++) this.hotbarGrid.appendChild(this.slotEl(inventory.slots, i))

    this.result.addEventListener('mousedown', e => {
      e.preventDefault()
      this.ops({ op: 'craft', size: this.size, all: e.shiftKey })
    })

    document.addEventListener('mousemove', e => {
      if (!this.isOpen) return
      this.cursorEl.style.left = `${e.clientX}px`
      this.cursorEl.style.top = `${e.clientY}px`
    })

    inventory.onChange(this.render)
  }

  inventory: Inventory
  /** every change goes through the world (server-checked in multiplayer) */
  ops: (op: InvOp) => void
  root = document.createElement('div')
  cursorEl = document.createElement('div')
  craftGrid: HTMLElement
  mainGrid: HTMLElement
  hotbarGrid: HTMLElement
  result: HTMLElement
  title: HTMLElement
  size: 2 | 3 = 2
  isOpen = false
  book: RecipeBook
  creative: CreativePane
  private slotEls: HTMLElement[] = []
  private craftEls: HTMLElement[] = []
  private equipEls: HTMLElement[] = []
  private equipBox: HTMLElement
  private qcEls: HTMLButtonElement[] = []
  /** what each Quick Craft button shows now: redrawn only when it changes */
  private qcShown = ''
  onClose: (() => void) | null = null

  private slotEl(slots: Slots, index: number) {
    const el = document.createElement('div')
    el.className = 'item'
    const space = slots === this.inventory.slots ? 'inv' : 'grid'
    el.addEventListener('mousedown', e => {
      e.preventDefault()
      if (e.shiftKey) this.ops({ op: 'shift', space, i: index })
      else this.ops({ op: 'click', space, i: index, right: e.button === 2 })
    })
    if (space === 'inv') this.slotEls[index] = el
    return el
  }

  open(size: 2 | 3) {
    this.size = size
    this.title.textContent = size === 3 ? 'Crafting Table' : 'Crafting'
    this.craftGrid.innerHTML = ''
    this.craftEls = []
    this.craftGrid.classList.toggle('three', size === 3)
    // armour is worn from the player's own inventory screen (not at a crafting table)
    this.equipBox.classList.toggle('hidden', size === 3)
    // the grid is always stored 3x3 row-major; the 2x2 uses its top-left cells
    for (let r = 0; r < size; r++)
      for (let c = 0; c < size; c++) {
        const i = r * 3 + c
        const el = this.slotEl(this.inventory.grid, i)
        this.craftEls[i] = el
        this.craftGrid.appendChild(el)
      }
    this.isOpen = true
    this.root.classList.remove('hidden')
    // a creative world's own inventory: the item list (a crafting table still crafts)
    const creative = this.inventory.infinite && size === 2
    this.root.classList.toggle('creative', creative)
    document.body.classList.toggle('inv-creative', creative)
    if (creative) this.title.textContent = 'Creative Inventory'
    this.creative.show(creative)
    if (creative) this.book.detach()
    else this.book.attach(size)
    this.render()
  }

  /**
   * Lay the screen out once, unseen, while a world is entered: the browser's first layout of it (its
   * text shaped in the pixel font, every slot's style) was a quarter-second freeze on a slow phone the
   * first time the inventory opened. Nothing is sent or moved (not a real open / close).
   */
  warm() {
    if (this.isOpen) return
    this.root.style.visibility = 'hidden'
    this.root.classList.remove('hidden')
    this.isOpen = true
    this.book.attach(2)
    this.render()
    void this.root.offsetHeight
    this.isOpen = false
    this.book.detach()
    this.root.classList.add('hidden')
    this.root.style.visibility = ''
  }

  close() {
    if (!this.isOpen) return
    this.isOpen = false
    // crafting grid and cursor go back into the inventory
    this.ops({ op: 'close' })
    this.root.classList.add('hidden')
    document.body.classList.remove('inv-creative')
    this.book.detach()
    this.cursorEl.classList.add('hidden')
    this.onClose?.()
  }

  render = () => {
    if (!this.isOpen) return
    const inv = this.inventory
    for (let i = 0; i < INVENTORY_SIZE; i++) renderSlot(this.slotEls[i], inv.slots[i])
    for (let i = 0; i < 9; i++) if (this.craftEls[i]) renderSlot(this.craftEls[i], inv.grid[i])
    for (let i = 0; i < 5; i++) {
      renderSlot(this.equipEls[i], inv.equip[i])
      this.equipEls[i].classList.toggle('filled', !!inv.equip[i])
    }
    const res = matchRecipe(inv.grid, this.size)
    renderSlot(this.result, res ? { id: res.id, count: res.count } : null)
    renderSlot(this.cursorEl, inv.cursor)
    this.cursorEl.classList.toggle('hidden', !inv.cursor)
    this.book.render()
    if (document.body.classList.contains('lava-mode')) this.renderQuick()
  }

  /** the Quick Craft buttons: the item each makes, whether it can, its recipe as small pictures */
  private renderQuick() {
    const choices = quickChoices(this.inventory.slots)
    const key = choices.map(c => `${c.id}:${c.can ? 1 : 0}${c.done ? 1 : 0}`).join(',')
    if (key === this.qcShown) return
    this.qcShown = key
    choices.forEach((c, i) => {
      const b = this.qcEls[i]
      if (!b) return
      const def = getItem(c.id)
      b.dataset.id = c.id
      b.classList.toggle('can', c.can)
      b.classList.toggle('done', c.done)
      const img = b.querySelector('img')!
      if (def?.icon) img.src = def.icon
      b.querySelector('.qc-name')!.textContent = c.done ? `${def?.name ?? c.id} ✓` : def?.name ?? c.id
      const cost = b.querySelector('.qc-cost') as HTMLElement
      cost.innerHTML = ''
      for (const [item, n] of c.needs) {
        const need = document.createElement('span')
        need.className = 'qc-need'
        const icon = getItem(item)?.icon
        if (icon) {
          const pic = document.createElement('img')
          pic.src = icon
          pic.alt = ''
          need.appendChild(pic)
        }
        need.append(String(n))
        cost.appendChild(need)
      }
      b.title = c.done ? 'You already carry the best one' : c.can ? `Make a ${def?.name ?? c.id} (logs turn into planks and sticks by themselves)` : `Not enough yet for a ${def?.name ?? c.id}`
    })
  }
}
