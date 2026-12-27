// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8495) Whether neighbouring iterations of a loop may run side by side, each instruction for all of them at once:
 *
 *     for (; j < n; j++) c[i * n + j] += x * b[k * n + j];
 *
 * They may when no iteration sees what another one stores, and when each array is read and stored at neighbouring
 * elements. How many iterations are asked about is the caller's choice, which knows the machine. A sum over the
 * iterations stays outside: its additions have an order.
 */
import {
  collectUses,
  type IrBinop,
  type IrInstr,
  type IrInstrForLoop,
  type IrInstrVecGet,
  type IrInstrVecSet,
  type IrType,
  type IrUnop,
  type IrValueId,
} from "../core/nodes.js";
import { irTypeEquals } from "../core/types.js";
import type { SlotFacts } from "./affine-index.js";
import { type CountedLoop, countedLoopOf, hasFullGroup, usesTest } from "./counted-loop.js";
import { accessesOf, elementsAreApart, type LoopScope } from "./element-dependence.js";
import { onlyCounts } from "./loop-range.js";
import { slotsWrittenIn } from "./loop-slots.js";

/** What a machine computes side by side. */
export interface Lanes {
  /** What an array of such numbers has as its elements. */
  readonly element: IrType;
  readonly count: number;
  /** For each operator on two numbers the one on two groups of them. */
  readonly operators: ReadonlyMap<string, IrBinop>;
  /** Puts one number into every lane. */
  readonly splat: IrUnop;
}

export interface SideBySideLoop {
  readonly counter: CountedLoop;
  /**
   * What computes a number of its own in each iteration, or stores an element. Everything else does the same in all of
   * them or computes an index, of which the first iteration's is the one that counts.
   */
  readonly wide: ReadonlySet<IrInstr>;
}

/** What a value is over the iterations of a group. Absent: the same in all of them. */
type Variation = "index" | "number";

const INDEX_ARITHMETIC: ReadonlySet<string> = new Set(["i32.add", "i32.sub", "i32.mul"]);

/** `loop`, when as many iterations of it may run side by side as there are lanes. */
export function sideBySideLoop(
  loop: IrInstrForLoop,
  lanes: Lanes,
  facts: SlotFacts,
  types: ReadonlyMap<IrValueId, IrType>,
): SideBySideLoop | undefined {
  const counter = countedLoopOf(loop, facts);
  if (counter?.step !== 1 || !hasFullGroup(counter, lanes.count)) return undefined;
  if (!onlyCounts(loop, counter)) return undefined;
  const wide = wideInstructions(loop, counter, lanes, types);
  if (!wide) return undefined;
  const scope: LoopScope = { outer: loop, counter, written: slotsWrittenIn(loop), facts };
  const accesses = accessesOf(scope);
  const neighbours = accesses.every(({ instr, index }) => {
    if (instr.inBounds !== true) return false;
    return !wide.has(instr) || index?.terms.get(counter.header) === 1;
  });
  return neighbours && elementsAreApart(accesses, lanes.count, scope) ? { counter, wide } : undefined;
}

/**
 * The numbers and stores of the body, when it stores, does nothing that the lanes cannot, and reads nothing from the test
 * that depends on the counter: the group computes that for its last iteration only.
 */
function wideInstructions(
  loop: IrInstrForLoop,
  counter: CountedLoop,
  { element, operators }: Lanes,
  types: ReadonlyMap<IrValueId, IrType>,
): ReadonlySet<IrInstr> | undefined {
  const variations = new Map<IrValueId, Variation>();
  const isElement = ({ vec, index }: IrInstrVecGet | IrInstrVecSet): boolean => {
    const array = types.get(vec);
    const hasLanes = array?.kind === "vec" && irTypeEquals(array.elementType, element);
    return hasLanes && !variations.has(vec) && variations.get(index) === "index";
  };
  /** `undefined` when the lanes cannot do it. A list of what they can: a new instruction kind stays out. */
  const variationOf = (instr: IrInstr): Variation | "none" | undefined => {
    const operands = collectUses(instr).map((value) => variations.get(value) ?? "none");
    switch (instr.kind) {
      case "slot.read":
        return instr.slotIndex === counter.slot ? "index" : "none";
      case "vec.set":
        return isElement(instr) && variations.get(instr.newValue) !== "index" ? "number" : undefined;
      case "const":
      case "unary":
      case "binary":
      case "vec.len":
      case "vec.get":
        if (operands.every((operand) => operand === "none")) return "none";
        if (instr.kind === "vec.get") return isElement(instr) ? "number" : undefined;
        if (instr.kind !== "binary") return undefined;
        if (INDEX_ARITHMETIC.has(instr.op)) return "index";
        return operators.has(instr.op) && !operands.includes("index") ? "number" : undefined;
      default:
        return undefined;
    }
  };
  const { cond, body, update } = loop;
  // Of the test only what depends on the counter counts, whatever it is.
  for (const instr of cond)
    if (instr.result !== null && variationOf(instr) !== "none") variations.set(instr.result, "index");
  if (usesTest(loop, ({ result }) => result !== null && variations.has(result))) return undefined;
  const wide = new Set<IrInstr>();
  for (const instr of body) {
    const variation = variationOf(instr);
    if (!variation) return undefined;
    if (variation === "number") wide.add(instr);
    if (variation !== "none" && instr.result !== null) variations.set(instr.result, variation);
  }
  const own = new Set(body.map((instr) => instr.result));
  const usesBody = update.some((instr) => collectUses(instr).some((value) => own.has(value)));
  return !usesBody && body.some((instr) => instr.kind === "vec.set") ? wide : undefined;
}
