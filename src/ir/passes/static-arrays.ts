// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * An array literal of numbers that never leaves its function lies at a fixed place, as a number buffer (#9055).
 *
 * An access then needs neither the array nor the address of its elements, and a call of the function allocates nothing.
 * All the arrays that one literal makes share the place, so one must be out of use before the next is made:
 *  - within an activation it is, since the array is a value, and one of a loop body lives for a single pass;
 *  - another activation starts only from code that runs between the literal and its last use, which has to be in sight.
 * A literal of constants that nothing writes to needs no such proof: its buffer holds the elements from the start.
 */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { codeInSight } from "../analysis/unseen-code.js";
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

type ArrayInstr = Extract<IrInstr, { kind: "vec.new_fixed" | "vec.get" | "vec.set" | "vec.len" }>;

interface ArrayLiteral {
  readonly literal: IrInstrVecNewFixed;
  /** The instructions that the literal stands in, and where. */
  readonly buffer: readonly IrInstr[];
  readonly position: number;
  /** Where the last use stands in `buffer`, `undefined` if one is outside of it. */
  lastUse: number | undefined;
  isWritten: boolean;
}

export function staticArrays(functions: readonly IrFunction[], registry: AllocSiteRegistry): readonly IrFunction[] {
  const isInSight = codeInSight(functions);
  return functions.map((fn) => {
    if (suspendsFunction(fn)) return fn;
    const { arrays, constants } = new ArrayUses(fn);
    const unseen = new UnseenPositions(isInSight);
    const buffers = new Map<IrValueId, IrNumberBuffer>();
    for (const [array, { literal, buffer, position, lastUse, isWritten }] of arrays) {
      const contents = literal.elements.flatMap((element) => constants.get(element) ?? []);
      const isConstant = !isWritten && contents.length === literal.elements.length;
      const isAlone = (): boolean =>
        lastUse === undefined
          ? fn.blocks.every(({ instrs }) => unseen.isNoneIn(instrs, 0, instrs.length))
          : unseen.isNoneIn(buffer, position + 1, lastUse + 1);
      if (!isConstant && !isAlone()) continue;
      buffers.set(array, {
        id: `${fn.unitId}:${array}`,
        name: `${fn.name}_array`,
        element: "float64",
        length: literal.elements.length,
        ...(isConstant ? { contents } : {}),
      });
    }
    return buffers.size === 0 ? fn : withBuffers(fn, buffers, registry);
  });
}

/** Where a buffer runs code that is not in sight, asked for many stretches of it. */
class UnseenPositions {
  /** For each buffer, how many of its first instructions do. */
  private readonly counts = new Map<readonly IrInstr[], readonly number[]>();

  constructor(private readonly isInSight: (instr: IrInstr) => boolean) {}

  isNoneIn(buffer: readonly IrInstr[], start: number, end: number): boolean {
    let counts = this.counts.get(buffer);
    if (!counts) {
      let count = 0;
      counts = [0, ...buffer.map((instr) => (this.isInSight(instr) ? count : ++count))];
      this.counts.set(buffer, counts);
    }
    return counts[start] === counts[end];
  }
}

/** The literals of a function whose elements are only read and written by an index in bounds. */
class ArrayUses {
  readonly arrays = new Map<IrValueId, ArrayLiteral>();
  readonly constants = new Map<IrValueId, number>();
  /** Where the walk stands in each buffer around the instruction it visits. */
  private readonly positions = new Map<readonly IrInstr[], number>();

  constructor({ blocks }: IrFunction) {
    // A block may stand before the one whose values it uses.
    for (const { instrs } of blocks) this.walk(instrs, this.readDefinition);
    for (const { instrs } of blocks) this.walk(instrs, this.readUses);
    for (const block of blocks) for (const value of collectTerminatorUses(block)) this.arrays.delete(value);
  }

  private walk(buffer: readonly IrInstr[], visit: (instr: IrInstr, buffer: readonly IrInstr[]) => void): void {
    for (const [position, instr] of buffer.entries()) {
      this.positions.set(buffer, position);
      visit(instr, buffer);
      forEachNestedBuffer(instr, (nested) => this.walk(nested, visit));
    }
    this.positions.delete(buffer);
  }

  private readonly readDefinition = (instr: IrInstr, buffer: readonly IrInstr[]): void => {
    if (instr.kind === "const" && instr.value.kind === "f64") {
      this.constants.set(instr.result!, instr.value.value);
    } else if (instr.kind === "vec.new_fixed" && asVal(instr.elementType)?.kind === "f64") {
      const position = this.positions.get(buffer)!;
      this.arrays.set(instr.result!, { literal: instr, buffer, position, lastUse: position, isWritten: false });
    }
  };

  private readonly readUses = (instr: IrInstr): void => {
    const isAccess = (instr.kind === "vec.get" || instr.kind === "vec.set") && instr.inBounds;
    const own = isAccess || instr.kind === "vec.len" ? instr.vec : undefined;
    for (const use of directUses(instr)) if (use !== own) this.arrays.delete(use);
    const array = isAccess ? this.arrays.get(instr.vec) : undefined;
    if (!array) return;
    array.isWritten ||= instr.kind === "vec.set";
    if (array.lastUse !== undefined) array.lastUse = this.positions.get(array.buffer);
  };
}

function isArrayInstr(instr: IrInstr): instr is ArrayInstr {
  return ["vec.new_fixed", "vec.get", "vec.set", "vec.len"].includes(instr.kind);
}

function withBuffers(
  fn: IrFunction,
  buffers: ReadonlyMap<IrValueId, IrNumberBuffer>,
  registry: AllocSiteRegistry,
): IrFunction {
  let { valueCount } = fn;
  const elementWrites = (buffer: IrNumberBuffer, elements: readonly IrValueId[]): readonly IrInstr[] =>
    elements.flatMap((newValue, position) => {
      const index = valueCount++ as IrValueId;
      return [
        { kind: "const", value: { kind: "i32", value: position }, result: index, resultType: irVal({ kind: "i32" }) },
        { kind: "buffer.set", buffer, index, newValue, result: null, resultType: null },
      ];
    });
  const onBuffer = (instr: ArrayInstr, buffer: IrNumberBuffer): IrInstr | readonly IrInstr[] => {
    const { result, resultType } = instr;
    switch (instr.kind) {
      case "vec.new_fixed":
        retireAllocsIn(instr, registry);
        return buffer.contents ? [] : elementWrites(buffer, instr.elements);
      case "vec.get":
        return { kind: "buffer.get", buffer, index: instr.index, result, resultType };
      case "vec.set":
        return { kind: "buffer.set", buffer, index: instr.index, newValue: instr.newValue, result, resultType };
      case "vec.len":
        return {
          kind: "const",
          value: { kind: instr.integer ? "i32" : "f64", value: buffer.length },
          result,
          resultType,
        };
    }
  };
  const replaced = (instr: IrInstr): IrInstr | readonly IrInstr[] => {
    if (!isArrayInstr(instr)) return mapNestedBuffers(instr, rebuild);
    const buffer = buffers.get(instr.kind === "vec.new_fixed" ? instr.result! : instr.vec);
    return buffer ? onBuffer(instr, buffer) : instr;
  };
  const rebuild = (instrs: readonly IrInstr[]): readonly IrInstr[] => flatMapArray(instrs, replaced);
  const blocks = fn.blocks.map((block) => ({ ...block, instrs: rebuild(block.instrs) }));
  return { ...fn, blocks, valueCount };
}
