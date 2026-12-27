// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10007) The code of a finished module as columns of 32-bit words, in GC instructions. A row is one instruction and a
// list is one buffer of them. A step that changes a list writes its new rows behind the others and keeps its number, so
// what holds the list does not change.
//
// `code-columns.ts` only describes object operations that stay instruction objects, for the passes before. This is the
// code itself: it takes over those passes one by one, from the last to the first (#9963).

import { claimWords, withRoomFor, withRows } from "../../shared/contracts/word-memory.js";
import { isStructured, type Operand, operandsOf } from "../model/instruction-operands.js";
import { replaceChildren, walkChildren } from "../model/instruction-walk.js";
import { type Instr, SOURCE_POS, type SourcePos } from "../model/instructions.js";
import type { WasmFunction } from "../model/module-records.js";
import type { LoweredInstr } from "../model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";
import { GC_FORMS, gcInstruction } from "./neutral-to-gc.js";
import { opNumber } from "./operation-numbers.js";

/** The number of an instruction that its row does not hold: `first` is its place in `kept`. */
const KEPT = -1;

const NO_LISTS: readonly number[] = [];

/** What the row of an operation holds. `fields`: where the instruction, which can be an object operation, has it. */
interface Shape {
  readonly op: Instr["op"];
  readonly number: number;
  readonly operands: readonly Operand[];
  readonly fields: readonly string[];
}
const shapes = new Map<string, Shape>();
const shapeOfNumber: Shape[] = [];

function shapeOf(op: LoweredInstr["op"]): Shape {
  const known = shapes.get(op);
  if (known) return known;
  const form = GC_FORMS.get(op);
  let shape: Shape;
  if (form) {
    const gc = shapeOf(form.op as Instr["op"]);
    shape = { ...gc, fields: gc.fields.map((name) => form.fields[name]!) };
  } else {
    const [number, operands] = [opNumber(op), operandsOf(op)];
    shape = { op: op as Instr["op"], number, operands, fields: operands.map(({ field }) => field) };
    shapeOfNumber[number] = shape;
  }
  shapes.set(op, shape);
  return shape;
}

/** Operands that take both halves of a row. */
const WIDE = new Set<string>(["i64", "f32", "f64"]);
const words = new DataView(new ArrayBuffer(8));
const isWord = (value: unknown): value is number => typeof value === "number" && (value | 0) === value;

export class PackedCode {
  /** The `opNumber` of the GC operation, or `KEPT`. */
  op: Int32Array;
  /** The operands, or both halves of the only one. */
  first: Int32Array;
  second: Int32Array;
  #kept: LoweredInstr[] = [];
  /** Per list, its first row and the row behind its last. */
  #start: number[] = [];
  #end: number[] = [];
  #nested: number[][] = [];
  readonly #lists = new Map<readonly LoweredInstr[], number>();
  readonly #positions: (SourcePos | undefined)[] | undefined;
  #rows = 0;

  /** `keepsPositions`: whether each row says where in the source it comes from. */
  constructor(keepsPositions: boolean, room = 1 << 12) {
    this.#positions = keepsPositions ? [] : undefined;
    [this.op, this.first, this.second] = [claimWords(room), claimWords(room), claimWords(room)];
  }

  /** The same code without its positions, to change apart from this one. */
  copy(): PackedCode {
    const copy = new PackedCode(false, 0);
    [copy.op, copy.first, copy.second] = withRows([this.op, this.first, this.second], this.op.length);
    [copy.#start, copy.#end] = [[...this.#start], [...this.#end]];
    [copy.#kept, copy.#nested] = [[...this.#kept], [...this.#nested]];
    copy.#rows = this.#rows;
    return copy;
  }

  get lists(): number {
    return this.#start.length;
  }
  start(list: number): number {
    return this.#start[list]!;
  }
  end(list: number): number {
    return this.#end[list]!;
  }

  /** The instruction of a row that the columns do not hold, with the lists nested in it, in the order of `walkChildren`. */
  kept(row: number): { readonly instr: LoweredInstr; readonly nested: readonly number[] } | undefined {
    if (this.op[row] !== KEPT) return undefined;
    return { instr: this.#kept[this.first[row]!]!, nested: this.#nested[this.first[row]!]! };
  }

  position(row: number): SourcePos | undefined {
    return this.#positions?.[row];
  }

  /** The list of `body`. A buffer that several instructions share is there once. */
  pack(body: readonly LoweredInstr[]): number {
    const known = this.#lists.get(body);
    if (known !== undefined) {
      if (this.#end[known]! < 0) throw new Error("Codegen error: cyclic instruction-array graph cannot be emitted");
      return known;
    }
    const list = this.#start.push(this.#rows) - 1;
    this.#end.push(-1);
    this.#lists.set(body, list);
    const start = this.#claimRows(body.length);
    for (let at = 0; at < body.length; at++) this.#write(start + at, body[at]!);
    this.#end[list] = start + body.length;
    return list;
  }

  /**
   * Visits the rows of `list` and of what is nested in it, in the order of `walkInstructionDag`: a list that several
   * instructions share once, and none that is in `seen`.
   */
  walk(list: number, visit: (row: number) => void, seen: Set<number> = new Set()): void {
    if (seen.has(list)) return;
    seen.add(list);
    /** The rest of the lists to visit, the next one last: a row and the end of its list. */
    const waiting = [this.start(list), this.end(list)];
    while (waiting.length) {
      const end = waiting.pop()!;
      let row = waiting.pop()!;
      while (row < end) {
        const nested = this.op[row] === KEPT ? this.#nested[this.first[row]!]! : NO_LISTS;
        visit(row++);
        if (!nested.length) continue;
        waiting.push(row, end);
        for (let at = nested.length - 1; at >= 0; at--) {
          const inner = nested[at]!;
          if (seen.has(inner)) continue;
          seen.add(inner);
          waiting.push(this.start(inner), this.end(inner));
        }
        break;
      }
    }
  }

  /** Empties every list that is neither in `roots` nor below them. A step over all lists would count what it names. */
  keepOnly(roots: Iterable<number>): void {
    const seen = new Set<number>();
    for (const list of roots) this.walk(list, () => {}, seen);
    for (let list = 0; list < this.lists; list++) if (!seen.has(list)) this.#end[list] = this.start(list);
    // Another body that is packed later starts from its own instructions.
    this.#lists.clear();
  }

  #claimRows(count: number): number {
    const start = this.#rows;
    this.#rows += count;
    [this.op, this.first, this.second] = withRoomFor([this.op, this.first, this.second], this.#rows);
    return start;
  }

  #write(row: number, instr: LoweredInstr, position = instr[SOURCE_POS]): void {
    if (this.#positions) this.#positions[row] = position;
    const written = shapes.has(instr.op) || GC_FORMS.has(instr.op) ? instr : gcInstruction(instr);
    if (!isStructured(written.op)) {
      const shape = shapeOf(written.op);
      if (this.#setOperands(row, shape, written)) {
        this.op[row] = shape.number;
        return;
      }
    }
    const kept = gcInstruction(written);
    const nested: number[] = [];
    walkChildren(kept, (child) => void nested.push(this.pack(child)));
    this.op[row] = KEPT;
    this.first[row] = this.#kept.push(kept) - 1;
    this.#nested.push(nested);
  }

  /** Answers false for operands that no row can hold: a vector, or a number that is wrong, which the encoder reports. */
  #setOperands(row: number, { operands, fields }: Shape, instr: LoweredInstr): boolean {
    if (!operands.length) return true;
    const values = instr as unknown as Record<string, unknown>;
    const value = values[fields[0]!];
    const { kind } = operands[0]!;
    if (WIDE.has(kind)) {
      if (kind === "i64") words.setBigInt64(0, value as bigint);
      else words.setFloat64(0, value as number);
      this.first[row] = words.getInt32(0);
      this.second[row] = words.getInt32(4);
      return true;
    }
    const second = operands.length > 1 ? values[fields[1]!] : 0;
    if (!isWord(value) || !isWord(second)) return false;
    this.first[row] = value;
    this.second[row] = second;
    return true;
  }

  /** The operand of a row that is not kept. */
  operand(row: number, at: number): number | bigint {
    if (at) return this.second[row]!;
    const { kind } = shapeOfNumber[this.op[row]!]!.operands[0]!;
    if (!WIDE.has(kind)) return this.first[row]!;
    words.setInt32(0, this.first[row]!);
    words.setInt32(4, this.second[row]!);
    return kind === "i64" ? words.getBigInt64(0) : words.getFloat64(0);
  }

  /** Puts `code` in front of `list`. */
  prepend(list: number, code: readonly LoweredInstr[]): void {
    const [from, to] = [this.start(list), this.end(list)];
    let next = this.#claimRows(code.length + to - from);
    this.#start[list] = next;
    for (const instr of code) this.#write(next++, instr);
    for (let row = from; row < to; row++) this.#copyRow(row, next++);
    this.#end[list] = next;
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
      const { op, operands } = shapeOfNumber[this.op[row]!]!;
      const fields = operands.map(({ field }, at) => [field, this.operand(row, at)]);
      instr = { op, ...Object.fromEntries(fields) } as unknown as Instr;
    }
    return (position === undefined ? instr : { ...instr, [SOURCE_POS]: position }) as Instr;
  }
}

/** A function whose body is a list of the module's `code`. */
export type PackedFunction = Omit<WasmFunction, "body"> & { readonly list: number };
/** A finished module with the bodies of its functions in columns. Constants are still instructions. */
export type Packed<M extends PhysicalModuleStorage<LoweredInstr>> = Omit<M, "functions"> & {
  readonly code: PackedCode;
  readonly functions: PackedFunction[];
};

export const packFunction = (code: PackedCode, { body, ...fn }: WasmFunction<LoweredInstr>): PackedFunction => ({
  ...fn,
  list: code.pack(body),
});

/** `keepsPositions`: whether a source map is wanted. */
export function packModule<M extends PhysicalModuleStorage<LoweredInstr>>(
  module: M,
  keepsPositions: boolean,
): Packed<M> {
  const code = new PackedCode(keepsPositions);
  return { ...module, code, functions: module.functions.map((fn) => packFunction(code, fn)) };
}

export function unpackModule<M extends PhysicalModuleStorage<LoweredInstr>>(module: Packed<M>): M {
  const { code, ...rest } = module;
  const lists = new Map<number, Instr[]>();
  const packed: readonly PackedFunction[] = module.functions;
  const functions = packed.map(({ list, ...fn }) => ({ ...fn, body: code.unpack(list, lists) }));
  return { ...rest, functions } as unknown as M;
}

/** What a step that works on the code as a whole may read of a module. */
export type PackedStorage = Packed<PhysicalModuleStorage<LoweredInstr>>;
