/**
 * `src/ir/passes/dead-code.ts` on the layout of `layout.ts`, for the comparison: the same steps as `core/src/dead_code.rs`,
 * so what is left between the two is the language and not the layout.
 */
import { ROW, ROW_WORDS, scratchWords, type Columns } from "./layout.ts";

const NONE = -1;
const HAS_EFFECT = 1;

export class FlatDeadCode {
  #i = 0;
  #o = 0;
  #f = 0;
  #changed = false;
  #droppedAt = 0;
  #droppedCount = 0;
  #pendingCount = 0;
  #live: Uint8Array;
  #hasEffect: Uint8Array;
  #reachable: Uint8Array;
  #unread: Int32Array;
  #pending: Int32Array;
  #places: Int32Array;
  #queue: Int32Array;

  constructor(
    private readonly m: Columns,
    private readonly dropped: Int32Array,
  ) {
    const words = scratchWords(m.functions);
    this.#live = new Uint8Array(words);
    this.#hasEffect = new Uint8Array(m.part.length);
    this.#reachable = new Uint8Array(words);
    this.#unread = new Int32Array(words);
    this.#pending = new Int32Array(words);
    this.#places = new Int32Array(words);
    this.#queue = new Int32Array(words);
  }

  run(row: number): void {
    const { m } = this;
    const f = row * ROW_WORDS;
    const F = m.functions;
    this.#i = F[f + ROW.instrs]!;
    this.#o = F[f + ROW.operands]!;
    this.#f = F[f + ROW.firsts]!;
    const blocks = F[f + ROW.blocks]!,
      count = F[f + ROW.blockCount]!,
      range = F[f + ROW.valueRange]!;
    const targets = F[f + ROW.targets]!;
    this.#live.fill(0, 0, range);
    this.#unread.fill(NONE, 0, range);
    this.#hasEffect.fill(0, 0, F[f + ROW.instrCount]!);
    this.#reachable.fill(0, 0, count);
    this.#changed = false;
    this.#droppedAt = this.#i + row + 1;
    this.#droppedCount = 0;
    this.#pendingCount = 0;
    this.#findReachable(blocks, count, targets);
    for (let b = 0; b < count; b++) this.#findEffects(m.blockFirst[blocks + b]!);
    for (let b = 0; b < count; b++)
      if (this.#reachable[b]) {
        this.#use(m.blockUses[blocks + b]!, m.blockUseCount[blocks + b]!);
        this.#meet(m.blockFirst[blocks + b]!);
      }
    while (this.#pendingCount > 0) {
      const definition = this.#unread[this.#pending[--this.#pendingCount]!]!;
      if (definition !== NONE) this.#keep(definition);
    }
    for (let b = 0; b < count; b++) {
      const first = m.blockFirst[blocks + b]!;
      if (this.#reachable[b]) m.blockFirst[blocks + b] = this.#sweep(first);
      else this.#dropBuffer(first);
    }
    const kept = this.#keepReachable(blocks, count, targets);
    F[f + ROW.changed] = this.#changed || kept !== count ? 1 : 0;
    F[f + ROW.blockCount] = kept;
    this.dropped[this.#i + row] = this.#droppedCount;
  }

  #findReachable(blocks: number, count: number, targets: number): void {
    const { m } = this;
    const queue = this.#queue;
    let waiting = 0;
    if (count > 0) {
      queue[0] = 0;
      waiting = 1;
    }
    while (waiting > 0) {
      const b = queue[--waiting]!;
      if (this.#reachable[b]) continue;
      this.#reachable[b] = 1;
      const start = targets + m.blockTargets[blocks + b]!;
      for (let at = start, end = start + m.blockTargetCount[blocks + b]!; at < end; at++) {
        const target = m.targets[at]!;
        if (target >= 0 && target < count) queue[waiting++] = target;
      }
    }
  }

  #findEffects(first: number): boolean {
    const { m } = this;
    const i = this.#i;
    let any = false;
    for (let instr = first; instr !== NONE; instr = m.next[i + instr]!) {
      let has = (m.flags[m.part[i + instr]!]! & HAS_EFFECT) !== 0;
      const count = m.bufferCount[i + instr]!;
      if (count) {
        const start = this.#f + m.buffers[i + instr]!;
        for (let b = start; b < start + count; b++) has = this.#findEffects(m.firsts[b]!) || has;
      }
      if (has) this.#hasEffect[instr] = 1;
      any ||= has;
    }
    return any;
  }

  #stays(instr: number): boolean {
    const result = this.m.result[this.#i + instr]!;
    return result === NONE || this.#hasEffect[instr] === 1 || this.#live[result] === 1;
  }

  #meet(first: number): void {
    const { m } = this;
    for (let instr = first; instr !== NONE; instr = m.next[this.#i + instr]!) {
      if (this.#stays(instr)) this.#keep(instr);
      else this.#unread[m.result[this.#i + instr]!] = instr;
    }
  }

  #keep(instr: number): void {
    const { m } = this;
    const at = this.#i + instr;
    this.#use(m.uses[at]!, m.useCount[at]!);
    const count = m.bufferCount[at]!;
    if (!count) return;
    const start = this.#f + m.buffers[at]!;
    for (let b = start; b < start + count; b++) this.#meet(m.firsts[b]!);
  }

  #use(start: number, count: number): void {
    const operands = this.m.operands,
      live = this.#live;
    for (let at = this.#o + start, end = at + count; at < end; at++) {
      const value = operands[at]!;
      if (live[value]) continue;
      live[value] = 1;
      this.#pending[this.#pendingCount++] = value;
    }
  }

  #sweep(first: number): number {
    const { m } = this;
    const i = this.#i;
    let head = NONE,
      last = NONE;
    for (let instr = first; instr !== NONE; ) {
      const next = m.next[i + instr]!;
      if (this.#stays(instr)) {
        const count = m.bufferCount[i + instr]!;
        if (count) {
          const start = this.#f + m.buffers[i + instr]!;
          for (let b = start; b < start + count; b++) m.firsts[b] = this.#sweep(m.firsts[b]!);
        }
        if (last === NONE) head = instr;
        else m.next[i + last] = instr;
        last = instr;
      } else {
        this.#drop(instr);
        this.#changed = true;
      }
      instr = next;
    }
    if (last !== NONE) m.next[i + last] = NONE;
    return head;
  }

  #drop(instr: number): void {
    const { m } = this;
    const at = this.#i + instr;
    const alloc = m.alloc[at]!;
    if (alloc !== NONE) this.dropped[this.#droppedAt + this.#droppedCount++] = alloc;
    m.part[at] = NONE;
    const start = this.#f + m.buffers[at]!;
    for (let b = start, end = start + m.bufferCount[at]!; b < end; b++) this.#dropBuffer(m.firsts[b]!);
  }

  #dropBuffer(first: number): void {
    for (let instr = first; instr !== NONE; instr = this.m.next[this.#i + instr]!) this.#drop(instr);
  }

  #keepReachable(blocks: number, count: number, targets: number): number {
    const { m } = this;
    let kept = 0;
    for (let b = 0; b < count; b++) this.#places[b] = this.#reachable[b] ? kept++ : NONE;
    if (kept === count) return kept;
    let targetCount = 0;
    for (let b = 0; b < count; b++) {
      const place = this.#places[b]!;
      if (place === NONE) continue;
      for (const column of [m.blockFirst, m.blockUses, m.blockUseCount, m.blockSource])
        column[blocks + place] = column[blocks + b]!;
      const start = targets + m.blockTargets[blocks + b]!;
      const length = m.blockTargetCount[blocks + b]!;
      m.blockTargets[blocks + place] = targetCount;
      m.blockTargetCount[blocks + place] = length;
      for (let at = start; at < start + length; at++) {
        const target = m.targets[at]!;
        if (target < 0 || target >= count) throw new Error(`branch to missing block ${target}`);
        m.targets[targets + targetCount++] = this.#places[target]!;
      }
    }
    return kept;
  }
}
