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
import { isStructured, type OperandKind, operandsOf } from "../model/instruction-operands.js";
import { nests, replaceChildren, walkChildren } from "../model/instruction-walk.js";
import { type Instr, SOURCE_POS, type SourcePos } from "../model/instructions.js";
import type { WasmFunction } from "../model/module-records.js";
import type { LoweredInstr, NeutralInstr } from "../model/neutral-instructions.js";
import { isVaried, neutralOperandsOf } from "../model/neutral-operands.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";
import { FixedParts } from "./fixed-parts.js";
import { GC_FORMS, gcInstruction } from "./neutral-to-gc.js";
import { opName, opNumber } from "./operation-numbers.js";

/**
 * The number of an instruction that its two words do not hold: `first` is the number of its fixed part, `second` the
 * place in `#nested` of how many lists it has and of their numbers.
 */
const KEPT = -1;

/** Whether rows name object operations as such, or as the GC instructions that they are for WasmGC. */
export type CodeForm = "neutral" | "gc";

type ListNumbers = Pick<Int32Array, "length" | "some" | "every" | typeof Symbol.iterator> & ArrayLike<number>;

/** What a list can be made of: a row that there is, such a row with other lists nested in it, or a new instruction. */
export type CodeEntry = number | { readonly row: number; readonly nested: readonly number[] } | LoweredInstr;

/** What the row of an operation holds. */
interface Shape {
  readonly op: LoweredInstr["op"];
  readonly number: number;
  /** Where the instruction, which can be an object operation that is packed in GC form, has the operands. */
  readonly fields: readonly string[];
  /** The kind of the operand that takes both halves of the row. */
  readonly wide?: OperandKind;
  /** Fields that are true or missing. They are bits of the second half. */
  readonly marks: readonly string[];
  /** Fields that no row can hold. */
  readonly apart: readonly string[];
  /** The number of the GC instruction with the same operands, or nothing where they decide which one it is. */
  readonly gc: number | undefined;
}
const NO_FIELDS: readonly string[] = [];
/** Operands that take both halves of a row. */
const WIDE = new Set<OperandKind | undefined>(["i64", "f32", "f64"]);

/** The shapes of one form, by operation and by number. */
class Shapes {
  readonly #ofOp = new Map<string, Shape>();
  readonly #ofNumber: Shape[] = [];
  readonly #form: CodeForm;
  constructor(form: CodeForm) {
    this.#form = form;
  }

  of(op: LoweredInstr["op"]): Shape {
    let shape = this.#ofOp.get(op);
    if (!shape) this.#ofOp.set(op, (shape = this.#form === "gc" ? this.#gcShape(op) : this.#neutralShape(op)));
    return shape;
  }
  at(number: number): Shape {
    return (this.#ofNumber[number] ??= this.of(opName(number)));
  }

  #gcShape(op: LoweredInstr["op"]): Shape {
    const form = GC_FORMS.get(op);
    if (!form) return shapeOf(op);
    const gc = shapeOf(form.op as Instr["op"]);
    return { ...gc, fields: gc.fields.map((name) => form.fields[name]!) };
  }
  #neutralShape(op: LoweredInstr["op"]): Shape {
    // The operands stand in the order of the GC form, so that `toGcForm` only has to rename the operation.
    const formed = this.#gcShape(op);
    const { fields = formed.fields, marks = NO_FIELDS, apart = NO_FIELDS } = neutralOperandsOf(op) ?? {};
    return { ...formed, op, number: opNumber(op), fields, marks, apart, gc: isVaried(op) ? undefined : formed.number };
  }
}
const SHAPES = { neutral: new Shapes("neutral"), gc: new Shapes("gc") };

function shapeOf(op: LoweredInstr["op"]): Shape {
  const [number, operands] = [opNumber(op), operandsOf(op)];
  const kind = operands[0]?.kind;
  return {
    op,
    number,
    gc: number,
    fields: operands.map(({ field }) => field),
    wide: WIDE.has(kind) ? kind : undefined,
    marks: NO_FIELDS,
    apart: NO_FIELDS,
  };
}

const words = new DataView(new ArrayBuffer(8));
const isWord = (value: unknown): value is number => typeof value === "number" && (value | 0) === value;

export class PackedCode {
  /** The `opNumber` of the operation, or `KEPT`. */
  op: Int32Array;
  /** The operands, or both halves of the only one. */
  first: Int32Array;
  second: Int32Array;
  #parts = new FixedParts();
  /** Per list, its first row and the row behind its last. */
  #start: Int32Array;
  #end: Int32Array;
  #lists = 0;
  #nested: Int32Array;
  #nestedWords = 0;
  readonly #listOf = new Map<readonly LoweredInstr[], number>();
  readonly #positions: (SourcePos | undefined)[] | undefined;
  #rows = 0;
  #form: CodeForm;
  #shapes: Shapes;

  /** `keepsPositions`: whether each row says where in the source it comes from. */
  constructor(keepsPositions: boolean, form: CodeForm = "gc", room = 1 << 12) {
    this.#form = form;
    this.#shapes = SHAPES[form];
    this.#positions = keepsPositions ? [] : undefined;
    [this.op, this.first, this.second] = [claimWords(room), claimWords(room), claimWords(room)];
    [this.#start, this.#end, this.#nested] = [claimWords(room), claimWords(room), claimWords(room)];
  }

  /** The same code without its positions, to change apart from this one. */
  copy(): PackedCode {
    const copy = new PackedCode(false, this.#form, 0);
    [copy.op, copy.first, copy.second] = withRows([this.op, this.first, this.second], this.op.length);
    [copy.#start, copy.#end] = withRows([this.#start, this.#end], this.#start.length);
    [copy.#nested] = withRows([this.#nested], this.#nested.length);
    [copy.#rows, copy.#lists, copy.#nestedWords] = [this.#rows, this.#lists, this.#nestedWords];
    // A fixed part never changes, so both can add to one table.
    copy.#parts = this.#parts;
    return copy;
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
    return this.op[row] === KEPT ? this.#parts.at(this.first[row]!) : undefined;
  }
  /** The {@link part} of a row with the lists nested in it, in the order of `walkChildren`. */
  kept(row: number): { readonly instr: LoweredInstr; readonly nested: ListNumbers } | undefined {
    const instr = this.part(row);
    if (!instr) return undefined;
    const place = this.second[row]!;
    return { instr, nested: this.#nested.subarray(place + 1, place + 1 + this.#nested[place]!) };
  }
  isEmpty(list: number): boolean {
    return this.start(list) === this.end(list);
  }

  /** The lists nested in `row`, in the order of `walkChildren`. */
  nestedIn(row: number): ListNumbers {
    return this.kept(row)?.nested ?? NO_WORDS;
  }

  name(row: number): LoweredInstr["op"] {
    return this.part(row)?.op ?? opName(this.op[row]!);
  }
  /** An operand that is a word, also of a kept row. */
  word(row: number, at: 0 | 1): number {
    const part = this.part(row);
    if (!part) return (at ? this.second : this.first)[row]!;
    return (part as unknown as Record<string, number>)[this.#shapes.of(part.op).fields[at]!]!;
  }
  /** Whether `mark`, a field that is true or missing, is there. */
  isMarked(row: number, mark: string): boolean {
    const part = this.part(row);
    if (part) return (part as unknown as Record<string, unknown>)[mark] === true;
    const bit = this.#shapes.at(this.op[row]!).marks.indexOf(mark);
    return bit >= 0 && (this.second[row]! & (1 << bit)) !== 0;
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
    const known = this.#listOf.get(body);
    if (known !== undefined) {
      if (this.#end[known]! < 0) throw new Error("Codegen error: cyclic instruction-array graph cannot be emitted");
      return known;
    }
    const list = this.#addList(this.#rows, -1);
    this.#listOf.set(body, list);
    const start = this.#claimRows(body.length);
    for (let at = 0; at < body.length; at++) this.#write(start + at, body[at]!);
    this.#end[list] = start + body.length;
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
    const seen = new Set([list]);
    /** The rest of the lists to visit, the next one last: a row and the end of its list. */
    const waiting = [this.start(list), this.end(list)];
    while (waiting.length) {
      const end = waiting.pop()!;
      let row = waiting.pop()!;
      while (row < end) {
        // Not `kept`, which makes objects: every step walks all rows.
        const place = this.second[row]!;
        const count = this.op[row] === KEPT ? this.#nested[place]! : 0;
        if (test(row++)) return true;
        if (!count) continue;
        waiting.push(row, end);
        for (let at = place + count; at > place; at--) {
          const inner = this.#nested[at]!;
          if (seen.has(inner)) continue;
          seen.add(inner);
          waiting.push(this.start(inner), this.end(inner));
        }
        break;
      }
    }
    return false;
  }

  /** `root` and the lists nested in it, each once and behind those nested in it, from the last row to the first. */
  innerFirst(root: number, found: Set<number> = new Set()): Set<number> {
    if (found.has(root)) return found;
    for (let row = this.end(root) - 1; row >= this.start(root); row--) {
      const nested = this.nestedIn(row);
      for (let at = nested.length - 1; at >= 0; at--) this.innerFirst(nested[at]!, found);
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
    // Another body that is packed later starts from its own instructions.
    this.#listOf.clear();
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
    [this.op, this.first, this.second] = withRoomFor([this.op, this.first, this.second], this.#rows);
    return start;
  }

  #write(row: number, instr: LoweredInstr, position = instr[SOURCE_POS]): void {
    if (this.#positions) this.#positions[row] = position;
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
    const nested: number[] = [];
    walkChildren(kept, (child) => void nested.push(this.pack(child)));
    this.op[row] = KEPT;
    this.first[row] = this.#parts.numberOf(kept);
    this.#setNested(row, nested);
  }

  #setNested(row: number, nested: ArrayLike<number>): void {
    const place = this.#nestedWords;
    this.#nestedWords += 1 + nested.length;
    [this.#nested] = withRoomFor([this.#nested], this.#nestedWords);
    this.#nested[place] = nested.length;
    this.#nested.set(nested, place + 1);
    this.second[row] = place;
  }

  /**
   * Answers false for what no row can hold: a vector, a missing or additional operand, or a number that is wrong, which
   * the encoder reports.
   */
  #setOperands(row: number, { fields, wide, marks, apart }: Shape, instr: LoweredInstr): boolean {
    if (!fields.length && !marks.length) return true;
    const values = instr as unknown as Record<string, unknown>;
    const value = fields.length ? values[fields[0]!] : 0;
    if (wide) {
      if (wide === "i64") words.setBigInt64(0, value as bigint);
      else words.setFloat64(0, value as number);
      this.first[row] = words.getInt32(0);
      this.second[row] = words.getInt32(4);
      return true;
    }
    let second = fields.length > 1 ? values[fields[1]!] : 0;
    if (!isWord(value) || !isWord(second)) return false;
    for (const field of apart) if (values[field] !== undefined) return false;
    for (let at = 0; at < marks.length; at++) if (values[marks[at]!]) second |= 1 << at;
    this.first[row] = value;
    this.second[row] = second;
    return true;
  }

  /** The operand of a row that is not kept. */
  operand(row: number, at: number): number | bigint {
    if (at) return this.second[row]!;
    const { wide } = this.#shapes.at(this.op[row]!);
    if (!wide) return this.first[row]!;
    words.setInt32(0, this.first[row]!);
    words.setInt32(4, this.second[row]!);
    return wide === "i64" ? words.getBigInt64(0) : words.getFloat64(0);
  }

  /** Puts `before` in front of `list` and `after` behind it. */
  extend(list: number, before: readonly LoweredInstr[], after: readonly LoweredInstr[] = []): void {
    const rows = Array.from({ length: this.end(list) - this.start(list) }, (_, at) => this.start(list) + at);
    this.rewrite(list, [...before, ...rows, ...after]);
  }

  /** Makes `list` consist of `entries`. */
  rewrite(list: number, entries: readonly CodeEntry[]): void {
    const start = this.#claimRows(entries.length);
    let next = start;
    for (const entry of entries) {
      const row = next++;
      if (typeof entry === "number") this.#copyRow(entry, row);
      else if ("op" in entry) this.#write(row, entry);
      else {
        this.#copyRow(entry.row, row);
        this.#setNested(row, entry.nested);
      }
    }
    [this.#start[list], this.#end[list]] = [start, next];
  }

  /** A new list of `entries`. */
  add(entries: readonly CodeEntry[]): number {
    const list = this.#addList(0, 0);
    this.rewrite(list, entries);
    return list;
  }

  /** Whether `test` holds for a row at or below a list. It answers for the code as it is when it is first asked. */
  holding(test: (row: number) => boolean): (list: number) => boolean {
    const known = new Map<number, boolean>();
    const holds = (list: number): boolean => {
      let answer = known.get(list);
      if (answer !== undefined) return answer;
      answer = false;
      for (let row = this.start(list); row < this.end(list) && !answer; row++)
        answer = test(row) || this.nestedIn(row).some(holds);
      known.set(list, answer);
      return answer;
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
    this.#start[list] = start;
    this.#end[list] = next;
  }

  #copyRow(from: number, to: number): void {
    for (const column of [this.op, this.first, this.second]) column[to] = column[from]!;
    if (this.#positions) this.#positions[to] = this.#positions[from];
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
      this.#setNested(at, nested);
    }
    return copy;
  }

  /** Makes a GC instruction of each object operation, and drops what only the steps before had to know. */
  toGcForm(): void {
    if (this.#form === "gc") return;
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
    const body: Instr[] = [];
    unpacked.set(list, body);
    for (let row = this.start(list); row < this.end(list); row++) body.push(this.#read(row, unpacked));
    return body;
  }

  /** The instruction of a row without nested code. */
  instruction(row: number): Instr {
    return this.#read(row, new Map());
  }

  #read(row: number, unpacked: Map<number, Instr[]>): Instr {
    const kept = this.kept(row);
    const position = this.position(row);
    let instr: LoweredInstr;
    if (kept) {
      let next = 0;
      instr = replaceChildren(kept.instr, () => this.unpack(kept.nested[next++]!, unpacked));
    } else {
      const { op, fields, marks } = this.#shapes.at(this.op[row]!);
      const values: Record<string, unknown> = { op };
      for (let at = 0; at < fields.length; at++) values[fields[at]!] = this.operand(row, at);
      for (let at = 0; at < marks.length; at++) if (this.second[row]! & (1 << at)) values[marks[at]!] = true;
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

export const packFunction = (code: PackedCode, { body, ...fn }: WasmFunction<LoweredInstr>): PackedFunction => ({
  ...fn,
  list: code.pack(body),
});

/** `fn` for a step that writes its body as objects. */
export const unpackFunction = (
  code: PackedCode,
  { list, ...fn }: PackedFunction,
  lists: Map<number, Instr[]> = new Map(),
): WasmFunction<NeutralInstr> => ({ ...fn, body: code.unpack(list, lists) as LoweredInstr[] as NeutralInstr[] });

/** `keepsPositions`: whether a source map is wanted. */
export function packModule<M extends PhysicalModuleStorage<LoweredInstr>>(
  module: M,
  keepsPositions: boolean,
  form: CodeForm = "gc",
): Packed<M> {
  const code = new PackedCode(keepsPositions, form);
  return { ...module, code, functions: module.functions.map((fn) => packFunction(code, fn)) };
}

export function unpackModule<M extends PhysicalModuleStorage<LoweredInstr>>(module: Packed<M>): M {
  const { code, ...rest } = module;
  const lists = new Map<number, Instr[]>();
  const packed: readonly PackedFunction[] = module.functions;
  const functions = packed.map((fn) => unpackFunction(code, fn, lists));
  return { ...rest, functions } as unknown as M;
}

/** What a step that works on the code as a whole may read of a module. */
export type PackedStorage = Packed<PhysicalModuleStorage<LoweredInstr>>;
