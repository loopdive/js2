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
import {
  collectTerminatorUses,
  directUses,
  flatMapArray,
  forEachNestedBuffer,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrVecNewFixed,
  type IrValueId,
} from "../core/nodes.js";
import type { IrNumberBuffer } from "../core/number-buffers.js";
import { asVal, irVal } from "../core/types.js";
import { retireAllocsIn } from "./alloc-discipline.js";

/** Each element takes a store of its own, and so many of them cost more code than the accesses save. */
const MAX_STORED = 256;

interface ArrayLiteral {
  readonly literal: IrInstrVecNewFixed;
  /** The instructions that the literal stands in, and where. */
  readonly buffer: readonly IrInstr[];
  readonly position: number;
  /** Where the last use stands in `buffer`, `undefined` if one is outside of it. */
  lastUse: number | undefined;
  isWritten: boolean;
}

/** `startsAgain` tells whether an instruction of `fn` can start `fn` again. */
export function staticArrays(
  fn: IrFunction,
  startsAgain: (instr: IrInstr) => boolean,
  registry: AllocSiteRegistry,
): IrFunction {
  if (suspendsFunction(fn)) return fn;
  const { arrays, buffers } = arraysOf(fn);
  if (arrays.size + buffers.size === 0) return fn;
  const definitions = definitionsOf(fn);
  const constantOf = (element: IrValueId): number[] => {
    const definition = definitions.get(element);
    return definition?.kind === "const" && definition.value.kind === "f64" ? [definition.value.value] : [];
  };
  const restarts = new RestartPositions(startsAgain);
  for (const [array, { literal, buffer, position, lastUse, isWritten }] of arrays) {
    const { length } = literal.elements;
    const contents = isWritten ? [] : literal.elements.flatMap(constantOf);
    const isConstant = !isWritten && contents.length === length;
    const isAlone = (): boolean =>
      lastUse === undefined
        ? fn.blocks.every(({ instrs }) => restarts.isNoneIn(instrs, 0, instrs.length))
        : restarts.isNoneIn(buffer, position + 1, lastUse + 1);
    if (!isConstant && (length > MAX_STORED || !isAlone())) continue;
    const place = { id: `${fn.unitId}:${array}`, name: `${fn.name}_array`, element: "float64", length } as const;
    buffers.set(array, isConstant ? { ...place, contents } : place);
  }
  return buffers.size === 0 ? fn : withBuffers(fn, buffers, registry);
}

/** Where a buffer starts the function again, asked for many stretches of it. */
class RestartPositions {
  /** For each buffer, how many of its first instructions do. */
  private readonly counts = new Map<readonly IrInstr[], readonly number[]>();

  constructor(private readonly startsAgain: (instr: IrInstr) => boolean) {}

  isNoneIn(buffer: readonly IrInstr[], start: number, end: number): boolean {
    let counts = this.counts.get(buffer);
    if (!counts) {
      let count = 0;
      counts = [0, ...buffer.map((instr) => (this.startsAgain(instr) ? ++count : count))];
      this.counts.set(buffer, counts);
    }
    return counts[start] === counts[end];
  }
}

/**
 * The literals of a function whose elements are only read and written by an index in bounds, and the buffers whose
 * values it has.
 */
function arraysOf({ blocks }: IrFunction) {
  const arrays = new Map<IrValueId, ArrayLiteral>();
  const buffers = new Map<IrValueId, IrNumberBuffer>();
  /** Where the walk stands in each buffer around the instruction it visits. */
  const positions = new Map<readonly IrInstr[], number>();
  const walk = (buffer: readonly IrInstr[], visit: (instr: IrInstr, buffer: readonly IrInstr[]) => void): void => {
    for (const [position, instr] of buffer.entries()) {
      positions.set(buffer, position);
      visit(instr, buffer);
      forEachNestedBuffer(instr, (nested) => walk(nested, visit));
    }
    positions.delete(buffer);
  };
  const addLiteral = (instr: IrInstr, buffer: readonly IrInstr[]): void => {
    if (instr.kind === "buffer.value") buffers.set(instr.result!, instr.buffer);
    if (instr.kind !== "vec.new_fixed" || asVal(instr.elementType)?.kind !== "f64") return;
    const position = positions.get(buffer)!;
    arrays.set(instr.result!, { literal: instr, buffer, position, lastUse: position, isWritten: false });
  };
  const addUses = (instr: IrInstr): void => {
    const isAccess = (instr.kind === "vec.get" || instr.kind === "vec.set") && instr.inBounds;
    const own = isAccess || instr.kind === "vec.len" ? instr.vec : undefined;
    for (const use of directUses(instr)) if (use !== own) arrays.delete(use);
    const array = isAccess ? arrays.get(instr.vec) : undefined;
    if (!array) return;
    array.isWritten ||= instr.kind === "vec.set";
    if (array.lastUse !== undefined) array.lastUse = positions.get(array.buffer);
  };
  // A block may stand before the one whose values it uses.
  for (const { instrs } of blocks) walk(instrs, addLiteral);
  if (arrays.size === 0) return { arrays, buffers };
  for (const { instrs } of blocks) walk(instrs, addUses);
  for (const block of blocks) for (const value of collectTerminatorUses(block)) arrays.delete(value);
  return { arrays, buffers };
}

function withBuffers(
  fn: IrFunction,
  buffers: ReadonlyMap<IrValueId, IrNumberBuffer>,
  registry: AllocSiteRegistry,
): IrFunction {
  let { valueCount } = fn;
  const elementWrites = (buffer: IrNumberBuffer, { elements, site }: IrInstrVecNewFixed): readonly IrInstr[] =>
    elements.flatMap((newValue, value) => {
      const index = valueCount++ as IrValueId;
      return [
        { kind: "const", value: { kind: "i32", value }, result: index, resultType: irVal({ kind: "i32" }), site },
        { kind: "buffer.set", buffer, index, newValue, result: null, resultType: null, site },
      ];
    });
  const replaced = (instr: IrInstr): IrInstr | readonly IrInstr[] => {
    const { result, resultType, site } = instr;
    const base = { result, resultType, site };
    switch (instr.kind) {
      case "vec.new_fixed": {
        const buffer = buffers.get(instr.result!);
        if (!buffer) return instr;
        retireAllocsIn(instr, registry);
        return buffer.contents ? [] : elementWrites(buffer, instr);
      }
      case "vec.get": {
        const buffer = instr.inBounds && buffers.get(instr.vec);
        return buffer ? { ...base, kind: "buffer.get", buffer, index: instr.index } : instr;
      }
      case "vec.set": {
        const { vec, index, newValue, inBounds } = instr;
        const buffer = inBounds && buffers.get(vec);
        return buffer ? { ...base, kind: "buffer.set", buffer, index, newValue } : instr;
      }
      case "vec.len": {
        const length = buffers.get(instr.vec)?.length;
        const kind = instr.integer ? "i32" : "f64";
        return length === undefined ? instr : { ...base, kind: "const", value: { kind, value: length } };
      }
      default:
        return mapNestedBuffers(instr, rebuild);
    }
  };
  const rebuild = (instrs: readonly IrInstr[]): readonly IrInstr[] => flatMapArray(instrs, replaced);
  const blocks = fn.blocks.map((block) => ({ ...block, instrs: rebuild(block.instrs) }));
  return { ...fn, blocks, valueCount };
}
