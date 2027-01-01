// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10007) The code of a module as columns of 32-bit words. A row is one instruction and a list is one buffer of them.
// The rows name object operations, which every backend lowers in its own way, until `toGcForm` makes them GC
// instructions. A step that changes a list writes its new rows behind the others and keeps its number, so what holds the
// list does not change.
//
// `code-columns.ts` only describes object operations that stay instruction objects, for the passes before. This is the
// code itself: it takes over those passes one by one, from the last to the first (#9963).

import { claimWords, NO_WORDS, withRoomFor, withRows } from "../../shared/contracts/word-memory.js";
import { isStructured } from "../model/instruction-operands.js";
import { keptList, nests, replaceChildren, rewriteChildren, walkChildren } from "../model/instruction-walk.js";
import { type Instr, SOURCE_POS, type SourcePos } from "../model/instructions.js";
import type { WasmFunction } from "../model/module-records.js";
import type { LoweredInstr, NeutralInstr } from "../model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";
import { FixedParts } from "./fixed-parts.js";
import { GC_FORMS, gcInstruction } from "./neutral-to-gc.js";
import { opName } from "./operation-numbers.js";
import { type CodeForm, SHAPES, type Shape, type Shapes } from "./row-shapes.js";
import { headOf, isStored, lookAtBody } from "./stored-body.js";

/**
 * The number of an instruction that its two words do not hold: `first` is the number of its fixed part, `second` the
 * place in `#nested` of how many lists it has and of their numbers.
 */
const KEPT = -1;

type ListNumbers = Pick<Int32Array, "length" | "some" | "every" | typeof Symbol.iterator> & ArrayLike<number>;

/**
 * What a list can be made of: a row that there is, or a new instruction, each also with other lists nested in it or with
 * another `first` operand.
 */
export type CodeEntry =
  | number
  | LoweredInstr
  | { readonly of: number | LoweredInstr; readonly nested?: readonly number[]; readonly first?: number };

/** The objects that code was packed from, for as long as a later step still recognizes instructions and lists by them. */
interface Originals {
  readonly instrs: (LoweredInstr | undefined)[];
  readonly bodies: (readonly LoweredInstr[] | undefined)[];
}

const NOTHING = { lists: 0, rows: 0 };
const words = new DataView(new ArrayBuffer(8));
const isWord = (value: unknown): value is number => typeof value === "number" && (value | 0) === value;

// A pass can carry a literal through columns without consulting its value.
// Preserve its identity through copies, and observe any use of either half.
type FloatLiteral = Extract<Instr, { op: "f64.const" }>;
const tracked = new WeakMap<FloatLiteral, number>();
export function trackPackedLiteral(instr: FloatLiteral, value: number | undefined) {
  if (value === undefined) tracked.delete(instr);
  else tracked.set(instr, value);
}

export class PackedCode {
  /** The `opNumber` of the operation, or `KEPT`. */
  op: Int32Array;
  /** The operands, or both halves of the only one. */
  #first: Int32Array;
  #second: Int32Array;
  #literals?: Map<number, FloatLiteral>;
  #parts = new FixedParts();
  /** Per list, its first row and the row behind its last. */
  #start: Int32Array;
  #end: Int32Array;
  #lists = 0;
  #nested: Int32Array;
  #nestedWords = 0;
  #listOf = new Map<readonly LoweredInstr[], number>();
  /** The same for the code that this one began with ({@link continued}). */
  #listOfBefore: ReadonlyMap<readonly LoweredInstr[], number> | undefined;
  /** How many lists and rows that code had, or 0 once one of them changed. */
  #finished = NOTHING;
  readonly #positions: (SourcePos | undefined)[] | undefined;
  #originals: Originals | undefined;
  #rows = 0;
  #form: CodeForm;
  #shapes: Shapes;

  /**
   * `keepsPositions`: whether each row says where in the source it comes from.
   * `keepsObjects`: whether code that no step changed is unpacked as the objects that it was packed from. A step that
   * writes to the columns itself is not for such code.
   */
  constructor(keepsPositions: boolean, form: CodeForm = "gc", room = 1 << 12, keepsObjects = false) {
    this.#originals = keepsObjects ? { instrs: [], bodies: [] } : undefined;
    this.#form = form;
    this.#shapes = SHAPES[form];
    this.#positions = keepsPositions ? [] : undefined;
    [this.op, this.#first, this.#second] = [claimWords(room), claimWords(room), claimWords(room)];
    [this.#start, this.#end, this.#nested] = [claimWords(room), claimWords(room), claimWords(room)];
  }

  /** The same code without its positions, to change apart from this one. */
  copy(keepsPositions = false): PackedCode {
    const copy = new PackedCode(keepsPositions, this.#form, 0);
    [copy.op, copy.#first, copy.#second] = withRows([this.op, this.#first, this.#second], this.op.length);
    [copy.#start, copy.#end] = withRows([this.#start, this.#end], this.#start.length);
    [copy.#nested] = withRows([this.#nested], this.#nested.length);
    [copy.#rows, copy.#lists, copy.#nestedWords] = [this.#rows, this.#lists, this.#nestedWords];
    // A fixed part never changes, so both can add to one table.
    if (this.#literals) copy.#literals = new Map(this.#literals);
    copy.#parts = this.#parts;
    return copy;
  }

  /**
   * A copy that also knows the objects that this code, which nothing changes any more, was packed from: packing one of
   * its bodies again answers the list that is there.
   */
  continued(keepsPositions: boolean): PackedCode {
    const next = this.copy(keepsPositions);
    next.#listOfBefore = this.#listOf;
    next.#finished = { lists: this.#lists, rows: this.#rows };
    next.#originals = this.#originals && {
      instrs: this.#originals.instrs.slice(),
      bodies: this.#originals.bodies.slice(),
    };
    return next;
  }

  get lists(): number {
    return this.#lists;
  }
  start(list: number): number {
    return this.#start[list]!;
  }
  end(list: number): number {
    return this.#end[list]!;
  }

  /** The fixed part of an instruction that its row does not hold: the instruction with empty lists, to read only. */
  part(row: number): LoweredInstr | undefined {
    return this.op[row] === KEPT ? this.#parts.at(this.#first[row]!) : undefined;
  }
  /** The {@link part} of a row with the lists nested in it, in the order of `walkChildren`. */
  kept(row: number): { readonly instr: LoweredInstr; readonly nested: ListNumbers } | undefined {
    const instr = this.part(row);
    if (!instr) return undefined;
    const place = this.#second[row]!;
    return { instr, nested: this.#nested.subarray(place + 1, place + 1 + this.#nested[place]!) };
  }
  rowsOf(list: number): number[] {
    const start = this.start(list);
    return Array.from({ length: this.end(list) - start }, (_, at) => start + at);
  }
  isEmpty(list: number): boolean {
    return this.start(list) === this.end(list);
  }

  /** The lists nested in `row`, in the order of `walkChildren`. */
  nestedIn(row: number): ListNumbers {
    if (this.op[row] !== KEPT) return NO_WORDS;
    const place = this.#second[row]!;
    const count = this.#nested[place]!;
    return count ? this.#nested.subarray(place + 1, place + 1 + count) : NO_WORDS;
  }

  name(row: number): LoweredInstr["op"] {
    return this.part(row)?.op ?? opName(this.op[row]!);
  }
  /** Whether the row is `op` with the operand `word`, if one is given. */
  is(row: number, op: LoweredInstr["op"], word?: number): boolean {
    return this.name(row) === op && (word === undefined || this.word(row, 0) === word);
  }
  isLocalAccess(row: number): boolean {
    const name = this.name(row);
    return name === "local.get" || name === "local.set" || name === "local.tee";
  }
  /** Whether both rows load the same local. */
  sameLocal(row: number, other: number): boolean {
    return this.is(row, "local.get") && this.is(other, "local.get", this.word(row, 0));
  }
  /** A raw column word, including the part number and nested offset for a kept row. */
  columnWord(row: number, at: 0 | 1): number {
    void this.#literals?.get(row)?.value;
    return (at ? this.#second : this.#first)[row]!;
  }
  /** An operand that is a word, also of a kept row. Of an operand that can be missing and is, it answers `undefined`. */
  word(row: number, at: 0 | 1): number {
    const part = this.part(row);
    if (!part) return this.columnWord(row, at);
    return (part as unknown as Record<string, number>)[this.#shapes.of(part.op).fields[at]!]!;
  }
  /** Whether `list` and all below it are as in the finished code that this one began with ({@link continued}). */
  isFinished(list: number): boolean {
    return list < this.#finished.lists;
  }
  /** What a finished `list` was packed from. */
  finishedBody(list: number): readonly LoweredInstr[] | undefined {
    return this.isFinished(list) ? this.#originals?.bodies[list] : undefined;
  }

  /** Changes an operand that {@link word} answers. */
  setWord(row: number, at: 0 | 1, value: number): void {
    this.#forget(row);
    const part = this.part(row);
    if (!part) (at ? this.#second : this.#first)[row] = value;
    else this.#first[row] = this.#parts.numberOf({ ...part, [this.#shapes.of(part.op).fields[at]!]: value });
  }
  /** Puts `change(part)` in the place of each part that rows have. */
  changeParts(change: (part: LoweredInstr) => LoweredInstr): void {
    this.#originals = undefined;
    this.#finished = NOTHING;
    const numbers = Int32Array.from({ length: this.#parts.size }, (_, at) => {
      const [part, next] = [this.#parts.at(at), change(this.#parts.at(at))];
      return next === part ? at : this.#parts.numberOf(next);
    });
    for (let row = 0; row < this.#rows; row++)
      if (this.op[row] === KEPT) this.#first[row] = numbers[this.#first[row]!]!;
  }
  /** Whether `mark`, a field that is true or missing, is there. */
  isMarked(row: number, mark: string): boolean {
    const part = this.part(row);
    if (part) return (part as unknown as Record<string, unknown>)[mark] === true;
    const bit = this.#shapes.at(this.op[row]!).marks.indexOf(mark);
    return bit >= 0 && (this.#second[row]! & (1 << bit)) !== 0;
  }

  /** The function that a `call` names. */
  callee(row: number): number | undefined {
    return this.name(row) === "call" ? this.word(row, 0) : undefined;
  }

  position(row: number): SourcePos | undefined {
    return this.#positions?.[row];
  }

  /** The list of `body`. A buffer that several instructions share is there once. */
  pack(body: readonly LoweredInstr[]): number {
    const known = this.#listOf.get(body) ?? this.#listOfBefore?.get(body);
    if (known !== undefined) {
      if (this.#end[known]! < 0) throw new Error("Codegen error: cyclic instruction-array graph cannot be emitted");
      return known;
    }
    const list = this.#addList(this.#rows, -1);
    this.#listOf.set(body, list);
    const start = this.#claimRows(body.length);
    for (let at = 0; at < body.length; at++) this.#write(start + at, body[at]!);
    this.#end[list] = start + body.length;
    if (this.#originals) this.#originals.bodies[list] = body;
    return list;
  }

  /** The list of a `body` that nothing else holds, and that is not to be kept for the sake of others with the same parts. */
  packAlone(body: readonly LoweredInstr[]): number {
    const others = this.#listOf;
    this.#listOf = new Map();
    const list = this.pack(body);
    this.#listOf = others;
    return list;
  }

  /**
   * Visits the rows of `list` and of what is nested in it, in the order of `walkInstructionDag`: a list that several
   * instructions share once.
   */
  walk(list: number, visit: (row: number) => void): void {
    this.some(list, (row) => {
      visit(row);
      return false;
    });
  }

  /** Whether `test` holds for a row that {@link walk} visits. */
  some(list: number, test: (row: number) => boolean): boolean {
    // (#9375) Most small bodies are straight lines. Only a nested row needs a stack and a set.
    let seen: Set<number> | undefined;
    let waiting: number[] | undefined;
    let row = this.start(list);
    let end = this.end(list);
    for (;;) {
      while (row < end) {
        const place = this.#second[row]!;
        const count = this.op[row] === KEPT ? this.#nested[place]! : 0;
        if (test(row++)) return true;
        if (!count) continue;
        seen ??= new Set([list]);
        waiting ??= [];
        waiting.push(row, end);
        for (let at = place + count; at > place; at--) {
          const inner = this.#nested[at]!;
          if (seen.has(inner)) continue;
          seen.add(inner);
          waiting.push(this.start(inner), this.end(inner));
        }
        break;
      }
      if (!waiting?.length) return false;
      end = waiting.pop()!;
      row = waiting.pop()!;
    }
  }

  /** Tests just the immediate children in order, without making a view for each structured instruction. */
  someNested(row: number, test: (list: number) => boolean): boolean {
    if (this.op[row] !== KEPT) return false;
    const place = this.#second[row]!;
    const end = place + this.#nested[place]!;
    for (let at = place + 1; at <= end; at++) if (test(this.#nested[at]!)) return true;
    return false;
  }

  /** Whether `test` holds for one of `rows` or for a row nested in one. */
  someBelow(rows: readonly number[], test: (row: number) => boolean): boolean {
    return rows.some((row) => test(row) || this.someNested(row, (list) => this.some(list, test)));
  }

  /** `root` and the lists nested in it, each once and behind those nested in it, from the last row to the first. */
  innerFirst(root: number, found: Set<number> = new Set()): Set<number> {
    if (found.has(root)) return found;
    for (let row = this.end(root) - 1; row >= this.start(root); row--) {
      if (this.op[row] !== KEPT) continue;
      const place = this.#second[row]!;
      for (let at = place + this.#nested[place]!; at > place; at--) this.innerFirst(this.#nested[at]!, found);
    }
    return found.add(root);
  }

  /** Empties every list that is neither in `roots` nor below them. A step over all lists would count what it names. */
  keepOnly(roots: Iterable<number>): void {
    const isKept = new Uint8Array(this.lists);
    const waiting = [...roots];
    for (let list = waiting.pop(); list !== undefined; list = waiting.pop()) {
      if (isKept[list]) continue;
      isKept[list] = 1;
      const end = this.end(list);
      for (let row = this.start(list); row < end; row++) for (const inner of this.nestedIn(row)) waiting.push(inner);
    }
    for (let list = 0; list < this.lists; list++) if (!isKept[list]) this.#end[list] = this.start(list);
    this.forgetBodies();
  }

  /** Another body that is packed later starts from its own instructions. */
  forgetBodies(): void {
    this.#listOf.clear();
    this.#listOfBefore = undefined;
  }

  #addList(start: number, end: number): number {
    const list = this.#lists++;
    [this.#start, this.#end] = withRoomFor([this.#start, this.#end], this.#lists);
    [this.#start[list], this.#end[list]] = [start, end];
    return list;
  }

  #claimRows(count: number): number {
    const start = this.#rows;
    this.#rows += count;
    [this.op, this.#first, this.#second] = withRoomFor([this.op, this.#first, this.#second], this.#rows);
    return start;
  }

  #write(row: number, instr: LoweredInstr, position = instr[SOURCE_POS]): void {
    this.#literals?.delete(row);
    if (this.#positions) this.#positions[row] = position;
    if (this.#originals) this.#originals.instrs[row] = position === instr[SOURCE_POS] ? instr : undefined;
    const form = this.#form;
    const written = form === "neutral" || GC_FORMS.has(instr.op) ? instr : gcInstruction(instr);
    if (!nests(written) && !isStructured(written.op)) {
      const shape = this.#shapes.of(written.op);
      if (this.#setOperands(row, shape, written)) {
        this.op[row] = shape.number;
        return;
      }
    }
    const kept = form === "neutral" ? written : gcInstruction(written);
    const children: LoweredInstr[][] = [];
    walkChildren(kept, (child) => void children.push(child));
    const nested: number[] = [];
    // Few frames per level: code can be nested deeply.
    for (const child of children) nested.push(this.pack(child));
    this.op[row] = KEPT;
    this.#first[row] = this.#parts.numberOf(kept);
    this.#putNested(row, nested);
  }

  #forget(row: number): void {
    if (row < this.#finished.rows) this.#finished = NOTHING;
    if (this.#literals) {
      void this.#literals.get(row)?.value;
      this.#literals.delete(row);
    }
    if (this.#originals) this.#originals.instrs[row] = undefined;
  }

  /** Puts `nested` in the place of the lists in `row`, which has as many. */
  setNested(row: number, nested: ArrayLike<number>): void {
    this.#forget(row);
    this.#putNested(row, nested);
  }

  #putNested(row: number, nested: ArrayLike<number>): void {
    const place = this.#nestedWords;
    this.#nestedWords += 1 + nested.length;
    [this.#nested] = withRoomFor([this.#nested], this.#nestedWords);
    this.#nested[place] = nested.length;
    this.#nested.set(nested, place + 1);
    this.#second[row] = place;
  }

  /**
   * Answers false for what no row can hold: a vector, a missing or additional operand, or a number that is wrong, which
   * the encoder reports.
   */
  #setOperands(row: number, { fields, wide, marks, apart }: Shape, instr: LoweredInstr): boolean {
    if (!fields.length && !marks.length) return true;
    const values = instr as unknown as Record<string, unknown>;
    let raw: number | undefined;
    if (instr.op === "f64.const" && instr[SOURCE_POS] === undefined && this.position(row) === undefined) {
      raw = tracked.get(instr);
      if (raw !== undefined) (this.#literals ??= new Map()).set(row, instr);
    }
    const value = raw ?? (fields.length ? values[fields[0]!] : 0);
    if (wide) {
      if (wide === "i64") words.setBigInt64(0, value as bigint);
      else words.setFloat64(0, value as number);
      this.#first[row] = words.getInt32(0);
      this.#second[row] = words.getInt32(4);
      return true;
    }
    let second = fields.length > 1 ? values[fields[1]!] : 0;
    if (!isWord(value) || !isWord(second)) return false;
    for (const field of apart) if (values[field] !== undefined) return false;
    for (let at = 0; at < marks.length; at++) if (values[marks[at]!]) second |= 1 << at;
    this.#first[row] = value;
    this.#second[row] = second;
    return true;
  }

  /** The operand of a row that is not kept. */
  operand(row: number, at: number): number | bigint {
    void this.#literals?.get(row)?.value;
    if (at) return this.#second[row]!;
    const { wide } = this.#shapes.at(this.op[row]!);
    if (!wide) return this.#first[row]!;
    words.setInt32(0, this.#first[row]!);
    words.setInt32(4, this.#second[row]!);
    return wide === "i64" ? words.getBigInt64(0) : words.getFloat64(0);
  }

  /** Puts `before` in front of `list` and `after` behind it. */
  extend(list: number, before: readonly LoweredInstr[], after: readonly LoweredInstr[] = []): void {
    this.rewrite(list, [...before, ...this.rowsOf(list), ...after]);
  }

  /** Makes `list` consist of `entries`. */
  rewrite(list: number, entries: readonly CodeEntry[]): void {
    const start = this.#claimRows(entries.length);
    let next = start;
    for (const entry of entries) {
      const row = next++;
      const { of, nested, first }: Exclude<CodeEntry, number | LoweredInstr> =
        typeof entry === "object" && "of" in entry ? entry : { of: entry };
      if (typeof of === "number") this.#copyRow(of, row);
      else this.#write(row, of);
      if (nested) this.setNested(row, nested);
      if (first !== undefined) this.setWord(row, 0, first);
    }
    this.#place(list, start, next);
  }

  /** A new list of `entries`. */
  add(entries: readonly CodeEntry[]): number {
    const list = this.#addList(0, 0);
    this.rewrite(list, entries);
    return list;
  }

  /** The row as it is, but with what `change` makes of the lists nested in it. */
  withNested(row: number, change: (list: number, at: number) => number): CodeEntry {
    const before = Array.from(this.nestedIn(row));
    const nested = before.map(change);
    return nested.every((list, at) => list === before[at]) ? row : { of: row, nested };
  }

  /** Whether `test` holds for a row at or below a list. It answers for the code as it is when it is first asked. */
  holding(test: (row: number) => boolean): (list: number) => boolean {
    // List numbers are dense. A pass can append new lists after it starts asking.
    const known: boolean[] = [];
    const holds = (list: number): boolean => {
      const answer = known[list];
      if (answer !== undefined) return answer;
      let found = false;
      for (let row = this.start(list); row < this.end(list) && !found; row++)
        found = test(row) || this.someNested(row, holds);
      known[list] = found;
      return found;
    };
    return holds;
  }

  /** Puts `replacement(row)`, which gets its position, in the place of each row of `list` for which it answers something. */
  replaceRows(list: number, replacement: (row: number) => readonly LoweredInstr[] | undefined): void {
    const [from, to] = [this.start(list), this.end(list)];
    const replaced = new Map<number, readonly LoweredInstr[]>();
    let length = to - from;
    for (let row = from; row < to; row++) {
      const code = replacement(row);
      if (!code) continue;
      replaced.set(row, code);
      length += code.length - 1;
    }
    if (!replaced.size) return;
    const start = this.#claimRows(length);
    let next = start;
    for (let row = from; row < to; row++) {
      const code = replaced.get(row);
      if (code) for (const instr of code) this.#write(next++, instr, this.position(row));
      else this.#copyRow(row, next++);
    }
    this.#place(list, start, next);
  }

  /** Gives `list` other rows. */
  #place(list: number, start: number, end: number): void {
    if (this.isFinished(list)) this.#finished = NOTHING;
    [this.#start[list], this.#end[list]] = [start, end];
  }

  #copyRow(from: number, to: number): void {
    for (const column of [this.op, this.#first, this.#second]) column[to] = column[from]!;
    const literal = this.#literals?.get(from);
    if (literal) this.#literals!.set(to, literal);
    if (this.#positions) this.#positions[to] = this.#positions[from];
    if (this.#originals) this.#originals.instrs[to] = this.#originals.instrs[from];
  }

  /** A copy of `list` and of all that is nested in it, a shared list once, to change apart from them. */
  copyOf(list: number, copies: Map<number, number> = new Map()): number {
    const known = copies.get(list);
    if (known !== undefined) return known;
    const [from, to] = [this.start(list), this.end(list)];
    const start = this.#claimRows(to - from);
    const copy = this.#addList(start, start + to - from);
    copies.set(list, copy);
    for (let row = from; row < to; row++) {
      const at = start + row - from;
      this.#copyRow(row, at);
      const kept = this.kept(row);
      if (!kept?.nested.length) continue;
      // Copying a nested list can move the columns.
      const nested = Array.from(kept.nested, (inner) => this.copyOf(inner, copies));
      this.setNested(at, nested);
    }
    return copy;
  }

  /** Makes a GC instruction of each object operation, and drops what only the steps before had to know. */
  toGcForm(): void {
    if (this.#form === "gc") return;
    this.#originals = undefined;
    this.#finished = NOTHING;
    /** The rows whose operation depends on more than the one before. */
    const others = new Map<number, LoweredInstr>();
    for (let list = 0; list < this.lists; list++)
      for (let row = this.start(list); row < this.end(list); row++) {
        const kept = this.part(row);
        if (kept) {
          if (!isStructured(kept.op)) others.set(row, kept);
          continue;
        }
        const { gc } = this.#shapes.at(this.op[row]!);
        if (gc !== undefined) this.op[row] = gc;
        else others.set(row, this.instruction(row));
      }
    [this.#form, this.#shapes] = ["gc", SHAPES.gc];
    for (const [row, instr] of others) this.#write(row, instr, this.position(row));
  }

  /** The instructions of `list` as objects, a shared list once. */
  unpack(list: number, unpacked: Map<number, Instr[]>): Instr[] {
    const known = unpacked.get(list);
    if (known) return known;
    const finished = this.finishedBody(list);
    if (finished) return finished as Instr[];
    const original = this.#originals?.bodies[list] as Instr[] | undefined;
    const read: Instr[] = [];
    for (let row = this.start(list); row < this.end(list); row++) read.push(this.#read(row, unpacked));
    const body = original ? keptList(original, read) : read;
    unpacked.set(list, body);
    return body;
  }

  /** The instruction of a row, to read only. If it is structured, its lists are empty and its position is missing. */
  shallow(row: number): LoweredInstr {
    return this.part(row) ?? this.#read(row, new Map());
  }
  /** The instructions of `list`, each as {@link shallow} gives it. */
  shallowOps(list: number): LoweredInstr[] {
    return this.rowsOf(list).map((row) => this.shallow(row));
  }
  /** The instruction of a row with all that is nested in it, a new one unless the code keeps its objects. */
  instruction(row: number): Instr {
    return this.#read(row, new Map());
  }

  #read(row: number, unpacked: Map<number, Instr[]>): Instr {
    const kept = this.kept(row);
    const nested: Instr[][] = [];
    if (kept) for (const list of kept.nested) nested.push(this.unpack(list, unpacked));
    let next = 0;
    const original = this.#originals?.instrs[row] ?? this.#literals?.get(row);
    if (original) return rewriteChildren(original as Instr, () => nested[next++]!);
    const position = this.position(row);
    let instr: LoweredInstr;
    if (kept) {
      instr = replaceChildren(kept.instr as Instr, () => nested[next++]!);
    } else {
      const { op, fields, marks } = this.#shapes.at(this.op[row]!);
      const values: Record<string, unknown> = { op };
      for (let at = 0; at < fields.length; at++) values[fields[at]!] = this.operand(row, at);
      for (let at = 0; at < marks.length; at++) if (this.#second[row]! & (1 << at)) values[marks[at]!] = true;
      instr = values as unknown as Instr;
    }
    return (position === undefined ? instr : { ...instr, [SOURCE_POS]: position }) as Instr;
  }
}

/** A function whose body is a list of the module's `code`. */
export type PackedFunction = Omit<WasmFunction, "body"> & { readonly list: number };
/** A module with the bodies of its functions in columns. Constants are still instructions. */
export type Packed<M extends PhysicalModuleStorage<LoweredInstr>> = Omit<M, "functions"> & {
  readonly code: PackedCode;
  readonly functions: PackedFunction[];
};

export const packFunction = (code: PackedCode, fn: WasmFunction<LoweredInstr>): PackedFunction => ({
  ...headOf(fn),
  list: isStored(fn) ? code.packAlone(lookAtBody(fn)) : code.pack(fn.body),
});

/** `fn` for a step that writes its body as objects. */
export const unpackFunction = (
  code: PackedCode,
  { list, ...fn }: PackedFunction,
  lists: Map<number, Instr[]> = new Map(),
): WasmFunction<NeutralInstr> => ({ ...fn, body: code.unpack(list, lists) as LoweredInstr[] as NeutralInstr[] });

/** `module` with the bodies of its functions in `code`. */
export const packInto = <M extends PhysicalModuleStorage<LoweredInstr>>(code: PackedCode, module: M): Packed<M> => ({
  ...module,
  code,
  functions: module.functions.map((fn) => packFunction(code, fn)),
});

/** `keepsPositions`: whether a source map is wanted. */
export const packModule = <M extends PhysicalModuleStorage<LoweredInstr>>(
  module: M,
  keepsPositions: boolean,
  form: CodeForm = "gc",
): Packed<M> => packInto(new PackedCode(keepsPositions, form), module);

export function unpackModule<M extends PhysicalModuleStorage<LoweredInstr>>(module: Packed<M>): M {
  const { code, ...rest } = module;
  const lists = new Map<number, Instr[]>();
  const packed: readonly PackedFunction[] = module.functions;
  const functions = packed.map((fn) => unpackFunction(code, fn, lists));
  return { ...rest, functions } as unknown as M;
}

/** Runs a step on code in columns between others that hold it as objects and recognize the objects behind the step. */
export function stepsInColumns<M extends PhysicalModuleStorage<LoweredInstr>>(
  module: M,
  step: (module: Packed<M>) => Packed<M>,
): M {
  const packed = packInto(new PackedCode(true, "neutral", undefined, true), module);
  const next = step(packed);
  return next === packed ? module : unpackModule(next);
}

/** What a step that works on the code as a whole may read of a module. */
export type PackedStorage = Packed<PhysicalModuleStorage<LoweredInstr>>;

/** The lists of all functions, each once and behind those nested in it. */
export function innerFirstLists({ code, functions }: PackedStorage): Set<number> {
  const lists = new Set<number>();
  for (const { list } of functions) code.innerFirst(list, lists);
  return lists;
}

/**
 * `root` with other rows in the lists for which `isSought` holds, inner lists first. What changes becomes a new list, so
 * another function with the same lists keeps them. `change` gives the entries of a list, where `keep(row)` is a row
 * as it is, but with the new lists nested in it.
 */
export function withChangedLists(
  code: PackedCode,
  root: number,
  isSought: (list: number) => boolean,
  change: (list: number, keep: (row: number) => CodeEntry) => readonly CodeEntry[],
): number {
  const changed = new Map<number, number>();
  const keep = (row: number) => code.withNested(row, (list) => changed.get(list) ?? list);
  for (const list of code.innerFirst(root)) {
    if (!isSought(list)) continue;
    const entries = change(list, keep);
    if (entries.some((entry) => typeof entry !== "number")) changed.set(list, code.add(entries));
  }
  return changed.get(root) ?? root;
}

/**
 * `root` with other rows where `replace` writes some to `out` and answers true, in the order of the code: a list before
 * what is nested in it, and a shared list where it is used first. Only lists for which `isSought` holds are read.
 */
export function withReplacedRows(
  code: PackedCode,
  root: number,
  isSought: (list: number) => boolean,
  replace: (row: number, out: CodeEntry[], start: number) => boolean,
): number {
  const rewritten = new Map<number, number>();
  const rewrite = (list: number): number => {
    const known = rewritten.get(list);
    if (known !== undefined || !isSought(list)) return known ?? list;
    const [start, end] = [code.start(list), code.end(list)];
    const out: CodeEntry[] = [];
    let isChanged = false;
    for (let row = start; row < end; row++) {
      if (replace(row, out, start)) {
        isChanged = true;
        continue;
      }
      const entry = code.withNested(row, rewrite);
      out.push(entry);
      isChanged ||= entry !== row;
    }
    const result = isChanged ? code.add(out) : list;
    rewritten.set(list, result);
    return result;
  };
  return rewrite(root);
}

/** The block at the beginning of `list`: the list in it, and its instructions, each as `shallow` gives it. */
export function openingBlock(code: PackedCode, list: number) {
  const row = code.start(list);
  if (code.isEmpty(list) || !code.is(row, "block")) return undefined;
  const [inner] = code.nestedIn(row) as Iterable<number>;
  const block = { ...code.shallow(row), body: code.shallowOps(inner!) } as Extract<NeutralInstr, { op: "block" }>;
  return { list: inner!, block };
}

/** A copy of `list`, and of what is nested in it, with other numbers of locals. `copies` gets the copy of each list. */
export function withLocals(
  code: PackedCode,
  list: number,
  numberOf: (local: number) => number,
  copies: Map<number, number> = new Map(),
): number {
  const copy = code.copyOf(list, copies);
  for (const inner of copies.values())
    for (let row = code.start(inner); row < code.end(inner); row++)
      if (code.isLocalAccess(row)) code.setWord(row, 0, numberOf(code.word(row, 0)));
  return copy;
}

/**
 * The functions with lists that no other function has: a list that one before has too is copied. So is one that finished
 * code has, unless the whole function is finished.
 */
export function withOwnLists(code: PackedCode, functions: readonly PackedFunction[]): PackedFunction[] {
  // The inputs can name only the original lists. A copy made here owns all its lists.
  const owner = new Uint32Array(code.lists);
  const claimed: number[] = [];
  let id = 0;
  const conflicts = (list: number): boolean => {
    if (owner[list]) return owner[list] !== id;
    if (code.isFinished(list)) return true;
    owner[list] = id;
    claimed.push(list);
    return false;
  };
  function shared(root: number) {
    if (conflicts(root)) return true;
    // The queue also records exactly which claims to release if a nested list is shared.
    for (const list of claimed) {
      const end = code.end(list);
      for (let row = code.start(list); row < end; row++) if (code.someNested(row, conflicts)) return true;
    }
    return false;
  }
  return functions.map((fn, index) => {
    if (code.isFinished(fn.list)) return fn;
    id = index + 1;
    claimed.length = 0;
    if (!shared(fn.list)) return fn;
    for (const list of claimed) owner[list] = 0;
    return { ...fn, list: code.copyOf(fn.list) };
  });
}
