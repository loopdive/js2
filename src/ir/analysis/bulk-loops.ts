// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10016) The loops that store one value into the elements of a number buffer in a row, or the elements of another one:
 *
 *     for (let i = from; i < to; i++) if (base + i < 576) a[base + i] = b[i];
 *
 * They call nothing and write nothing else but their counter. A test that an index lies in a buffer is taken to hold in
 * all passes: the answer lists it, and only a caller that makes sure of it in front of the loop may rely on the rest.
 */
import type { IrInstr, IrInstrBufferGet, IrInstrBufferSet, IrValueId } from "../core/nodes.js";
import { BUFFER_LAYOUTS } from "../core/number-buffers.js";
import { asVal, type IrType } from "../core/types.js";
import type { SlotFacts } from "./affine-index.js";
import { LoopConstants } from "./loop-constants.js";
import { loopRangeOf, onlyCounts, REPEATABLE, type LoopRange } from "./loop-range.js";
import type { IrLoop } from "./slot-ssa.js";

/** `index`, which each pass adds one to, has to be less than `end` in all of them, and not to be negative. */
interface PlaceTest {
  readonly index: IrValueId;
  readonly end: number;
}

export interface BulkLoop {
  readonly range: LoopRange;
  /** Its index goes up by one with each pass. */
  readonly store: IrInstrBufferSet;
  /** What the store copies, at an index that goes up as well. Without it, all passes store the same value. */
  readonly source: IrInstrBufferGet | undefined;
  readonly tests: readonly PlaceTest[];
  /** The instructions of the loop. */
  readonly inside: ReadonlySet<IrInstr>;
}

/** An i32 that starts here and goes up does not turn negative in front of this. */
const INT32_END = 2 ** 31;

export function bulkLoopOf(
  loop: IrLoop,
  facts: SlotFacts,
  types: ReadonlyMap<IrValueId, IrType>,
): BulkLoop | undefined {
  if (loop.params?.length) return undefined;
  const range = loopRangeOf(loop, facts);
  if (range?.step !== 1 || asVal(types.get(range.bound)!)?.kind !== "i32") return undefined;
  if (!onlyCounts(loop, range, REPEATABLE)) return undefined;
  const constants = new LoopConstants(loop, facts, types);
  if (!constants.of(range.bound)) return undefined;
  return new BulkBody(range, constants, facts).read(loop.body);
}

/** How much a pass adds to a number. */
type Step = 0 | 1 | undefined;

class BulkBody {
  readonly #tests: PlaceTest[] = [];
  readonly #steps = new Map<IrValueId, Step>();
  #store: IrInstrBufferSet | undefined;

  constructor(
    private readonly range: LoopRange,
    private readonly constants: LoopConstants,
    private readonly facts: SlotFacts,
  ) {}

  read(body: readonly IrInstr[]): BulkLoop | undefined {
    if (!this.#isBulk(body) || !this.#store || this.#stepOf(this.#store.index) !== 1) return undefined;
    const answer = { range: this.range, store: this.#store, tests: this.#tests, inside: this.constants.inside };
    if (this.constants.of(this.#store.newValue)) return { ...answer, source: undefined };
    const source = this.#sourceOf(this.#store);
    return source && this.#stepOf(source.index) === 1 ? { ...answer, source } : undefined;
  }

  /** Whether `buffer` only computes, but for one store and the step of the counter. */
  #isBulk(buffer: readonly IrInstr[]): boolean {
    return buffer.every((instr) => {
      switch (instr.kind) {
        case "buffer.set":
          if (this.#store) return false;
          this.#store = instr;
          return true;
        case "buffer.get":
          return true;
        case "slot.write":
          return instr.slotIndex === this.range.slot;
        case "if":
        case "if.stmt":
          return this.#holds(instr.cond) && this.#isBulk(instr.then);
        default:
          return REPEATABLE.has(instr.kind);
      }
    });
  }

  /** Whether `condition` is a test of a place, which then is one of the answer. */
  #holds(condition: IrValueId): boolean {
    const test = this.facts.defs.get(condition);
    if (test?.kind !== "binary" || test.op !== "i32.lt_u" || this.#stepOf(test.lhs) !== 1) return false;
    const end = this.facts.defs.get(test.rhs);
    if (end?.kind !== "const" || end.value.kind !== "i32") return false;
    this.#tests.push({ index: test.lhs, end: end.value.value });
    return true;
  }

  #sourceOf({ buffer, newValue }: IrInstrBufferSet): IrInstrBufferGet | undefined {
    const { storage } = BUFFER_LAYOUTS[buffer.element];
    let read = this.#definitionOf(newValue);
    // A narrow signed element, whose sign the store leaves out again.
    if (read?.kind === "binary" && read.op === "js.shr_s" && this.#isConstant(read.rhs, SIGN_BITS[storage])) {
      const shifted = this.#definitionOf(read.lhs);
      const isSign =
        shifted?.kind === "binary" && shifted.op === "js.shl" && this.#isConstant(shifted.rhs, SIGN_BITS[storage]);
      read = isSign ? this.#definitionOf(shifted.lhs) : undefined;
    }
    if (read?.kind !== "buffer.get") return undefined;
    return BUFFER_LAYOUTS[read.buffer.element].storage === storage ? read : undefined;
  }

  /** What defines `value`, behind the tests that hold. */
  #definitionOf(value: IrValueId): IrInstr | undefined {
    const def = this.facts.defs.get(value);
    return def?.kind === "if" ? this.#definitionOf(def.thenValue) : def;
  }

  #isConstant(value: IrValueId, number: number | undefined): boolean {
    const def = this.facts.defs.get(value);
    return def?.kind === "const" && def.value.kind === "i32" && def.value.value === number;
  }

  #stepOf(value: IrValueId): Step {
    if (!this.#steps.has(value)) this.#steps.set(value, this.#computeStep(value));
    return this.#steps.get(value);
  }

  #computeStep(value: IrValueId): Step {
    const def = this.facts.defs.get(value);
    const constant = this.constants.of(value);
    if (constant) return asVal(constant.type)?.kind === "i32" || isWord(def) ? 0 : undefined;
    if (def?.kind === "slot.read") return this.#isCounter(value) ? 1 : undefined;
    if (def?.kind === "binary") return this.#stepOfSum(def.op, def.lhs, def.rhs);
    if (def?.kind !== "unary") return undefined;
    // An index that is no i32 then starts as one that is not in its buffer.
    if (def.op === "i32.trunc_sat_f64_s") return this.#stepOf(def.rand);
    if (def.op !== "f64.convert_i32_s" || this.#stepOf(def.rand) !== 1) return undefined;
    // An i32 starts again at the other end of int32, which an f64 does not. The counter ends in front of that.
    if (!this.#isCounter(def.rand)) this.#tests.push({ index: def.rand, end: INT32_END });
    return 1;
  }

  #stepOfSum(op: string, lhs: IrValueId, rhs: IrValueId): Step {
    const [left, right] = [this.#stepOf(lhs), this.#stepOf(rhs)];
    if (left === undefined || right === undefined || left + right !== 1) return undefined;
    if (op === "i32.add" || op === "f64.add") return 1;
    return (op === "i32.sub" || op === "f64.sub") && left === 1 ? 1 : undefined;
  }

  #isCounter(value: IrValueId): boolean {
    return this.facts.ssa.reaching.get(value) === this.range.header;
  }
}

/** Whether an f64 is an integer of 32 bits, such as what `js.bitor` answers. A sum of many such ones is exact. */
function isWord(def: IrInstr | undefined): boolean {
  if (def?.kind === "const")
    return def.value.kind === "f64" && Math.abs(def.value.value) < 2 ** 32 && Number.isInteger(def.value.value);
  return def?.kind === "unary" ? def.op === "f64.convert_i32_s" : def?.kind === "binary" && def.op.startsWith("js.");
}

/** The bits above a narrow element. */
const SIGN_BITS: Readonly<Record<string, number>> = { i8: 24, i16: 16 };
