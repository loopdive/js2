// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * An array literal of numbers that never leaves its function lies at a fixed place, as a number buffer (#9055).
 *
 * On linear memory an access then does not load the address of the elements from the array, and on both backends the
 * literal allocates nothing.
 * All the arrays that one literal makes share the place, so one must be out of use before the next is made:
 *  - within an activation it is, since the array is a value, and one of a loop body lives for a single pass;
 *  - no other activation may start between the literal and its last use.
 * A literal of constants that nothing writes to needs no such proof: its buffer holds the elements from the start.
 *
 * (#9472) The value of a number buffer, which a call was inlined with, is accessed as that buffer.
 */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { suspendsFunction } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrVecNewFixed, IrValueId } from "../core/nodes.js";
import type { IrNumberBuffer } from "../core/number-buffers.js";
import { asVal } from "../core/types.js";
import type { BufferWriter } from "../packed/buffer-writer.js";
import { dropInstruction, replaceInstruction, rewriteInstructions } from "../packed/edits.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { placesOf } from "../packed/places.js";
import { onPacked, readingOf } from "../packed/reading.js";
import { PackedNewValues } from "./new-values.js";

/** Each element takes a store of its own, and so many of them cost more code than the accesses save. */
const MAX_STORED = 256;

interface ArrayLiteral {
  readonly literal: IrInstrVecNewFixed;
  /** The row that makes it. */
  readonly creation: number;
  /** The instruction with the last use, of those in the same buffer as the literal; `NONE` if a use is outside of it. */
  lastUse: number;
  isWritten: boolean;
}

/** `startsAgain` tells whether an instruction of `fn` can start `fn` again. */
export function staticArrays(
  fn: IrFunction,
  startsAgain: (instr: IrInstr) => boolean,
  registry: AllocSiteRegistry,
): IrFunction {
  if (suspendsFunction(fn)) return fn;
  const packed = readingOf(fn);
  const { arrays, buffers } = arraysIn(packed);
  if (arrays.size > 0) keepStayingArrays(packed, arrays);
  if (arrays.size + buffers.size === 0) return fn;
  const definitions = definitionsOf(fn);
  const constantOf = (element: IrValueId): number[] => {
    const definition = definitions.get(element);
    return definition?.kind === "const" && definition.value.kind === "f64" ? [definition.value.value] : [];
  };
  const restarts = new Restarts(packed, startsAgain);
  for (const [array, { literal, creation, lastUse, isWritten }] of arrays) {
    const { length } = literal.elements;
    const contents = isWritten ? [] : literal.elements.flatMap(constantOf);
    const isConstant = !isWritten && contents.length === length;
    const isAlone = (): boolean => (lastUse === NONE ? restarts.isNone() : restarts.isNoneIn(creation, lastUse));
    if (!isConstant && (length > MAX_STORED || !isAlone())) continue;
    const place = { id: `${fn.unitId}:${array}`, name: `${fn.name}_array`, element: "float64", length } as const;
    buffers.set(array, isConstant ? { ...place, contents } : place);
  }
  if (buffers.size === 0) return fn;
  return onPacked(fn, (packed) => {
    rewriteInstructions(packed, (instr, out) => accessBuffers(packed, instr, out, buffers, registry));
    return true;
  });
}

/** Where a function starts itself again, asked for many stretches of it. */
class Restarts {
  /** For each instruction, once asked. */
  readonly #answers: (boolean | undefined)[] = [];

  constructor(
    private readonly packed: PackedFunction,
    private readonly startsAgain: (instr: IrInstr) => boolean,
  ) {}

  isNone(): boolean {
    const { blockCount, blockFirst, next } = this.packed;
    for (let block = 0; block < blockCount; block++)
      for (let instr = blockFirst[block]!; instr !== NONE; instr = next[instr]!) if (this.#isAt(instr)) return false;
    return true;
  }

  /** Whether none is behind `start` up to `end`, which is `start` or follows it in the same buffer. */
  isNoneIn(start: number, end: number): boolean {
    for (let instr = start; instr !== end; ) {
      instr = this.packed.next[instr]!;
      if (this.#isAt(instr)) return false;
    }
    return true;
  }

  #isAt(instr: number): boolean {
    return (this.#answers[instr] ??= this.startsAgain(this.packed.sources[instr]!));
  }
}

/** The arrays that literals make, and the buffers whose values the function has. */
function arraysIn(packed: PackedFunction) {
  const arrays = new Map<number, ArrayLiteral>();
  const buffers = new Map<number, IrNumberBuffer>();
  for (const creation of packed.inOrder()) {
    const literal = packed.sources[creation]!;
    if (literal.kind === "buffer.value") buffers.set(literal.result!, literal.buffer);
    if (literal.kind === "vec.new_fixed" && asVal(literal.elementType)?.kind === "f64")
      arrays.set(literal.result!, { literal, creation, lastUse: creation, isWritten: false });
  }
  return { arrays, buffers };
}

/** Leaves those of `arrays` whose elements are only read and written by an index in bounds, and notes their uses. */
function keepStayingArrays(packed: PackedFunction, arrays: Map<number, ArrayLiteral>): void {
  const { rows, buffer, around } = placesOf(packed);
  for (const user of rows) {
    const instr = packed.sources[user]!;
    const isAccess = (instr.kind === "vec.get" || instr.kind === "vec.set") && instr.inBounds;
    const own = isAccess || instr.kind === "vec.len" ? instr.vec : undefined;
    packed.forEachOperand(user, (use) => {
      if (use !== own) arrays.delete(use);
    });
    const array = isAccess ? arrays.get(instr.vec) : undefined;
    if (!array) continue;
    array.isWritten ||= instr.kind === "vec.set";
    if (array.lastUse === NONE) continue;
    let use = user;
    while (use !== NONE && buffer[use] !== buffer[array.creation]) use = around[use]!;
    array.lastUse = use;
  }
  packed.forEachTerminatorUse((value) => arrays.delete(value));
}

/** Puts at the end of `out` what `instr` becomes if the arrays in `buffers` are buffers. */
function accessBuffers(
  packed: PackedFunction,
  instr: number,
  out: BufferWriter,
  buffers: ReadonlyMap<number, IrNumberBuffer>,
  registry: AllocSiteRegistry,
): void {
  const source = packed.sources[instr]!;
  const { result, resultType, site } = source;
  const buffer =
    source.kind === "vec.new_fixed"
      ? buffers.get(result!)
      : source.kind === "vec.get" || source.kind === "vec.set" || source.kind === "vec.len"
        ? buffers.get(source.vec)
        : undefined;
  if (!buffer) {
    out.add(instr);
    return;
  }
  const base = { result, resultType, site };
  switch (source.kind) {
    case "vec.new_fixed":
      dropInstruction(packed, instr, registry);
      if (!buffer.contents) writeElements(packed, buffer, source, out);
      return;
    case "vec.get":
      replaceInstruction(packed, instr, { ...base, kind: "buffer.get", buffer, index: source.index });
      break;
    case "vec.set": {
      const { index, newValue } = source;
      replaceInstruction(packed, instr, { ...base, kind: "buffer.set", buffer, index, newValue });
      break;
    }
    case "vec.len": {
      const value = { kind: source.integer ? "i32" : "f64", value: buffer.length } as const;
      replaceInstruction(packed, instr, { ...base, kind: "const", value });
    }
  }
  out.add(instr);
}

function writeElements(
  packed: PackedFunction,
  buffer: IrNumberBuffer,
  { elements, site }: IrInstrVecNewFixed,
  out: BufferWriter,
): void {
  const values = new PackedNewValues(packed);
  elements.forEach((newValue, place) => {
    const index = values.constantWord(place, { site }, out);
    out.push({ kind: "buffer.set", buffer, index, newValue, result: null, resultType: null, site });
  });
}
