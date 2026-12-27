// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10016) The loops whose passes store the same value into one element of a number buffer after the other, or copy one
 * element after the other from a buffer to a buffer:
 *
 *     for (let i = from; i < to; i++) if (base + i < 576) a[base + i] = b[i];
 *
 * The answer is about a loop in which every test `index < length` holds, and lists these tests. The caller has to make
 * sure of them in front of the loop.
 */
import type { IrInstr, IrInstrBinary, IrInstrBufferGet, IrInstrBufferSet, IrValueId } from "../core/nodes.js";
import { BUFFER_LAYOUTS } from "../core/number-buffers.js";
import { asVal, type IrType } from "../core/types.js";
import type { SlotFacts } from "./affine-index.js";
import { testedLength } from "./index-conversions.js";
import { LoopConstants } from "./loop-constants.js";
import { loopRangeOf, onlyCounts, REPEATABLE, type LoopRange } from "./loop-range.js";
import type { IrLoop } from "./slot-ssa.js";
import { neverFails } from "./speculation.js";
import type { IrDefinitions } from "./value-ranges.js";

/** The unsigned test `index < length` of an index that goes up by one with each pass. */
interface PlaceTest {
  readonly index: IrValueId;
  readonly length: number;
}

export interface BulkLoop {
  readonly range: LoopRange;
  /** Its index goes up by one with each pass. */
  readonly store: IrInstrBufferSet;
  /** What the store copies, at an index that goes up as well. Without it, all passes store the same value. */
  readonly source: IrInstrBufferGet | undefined;
  readonly tests: readonly PlaceTest[];
  /** The definitions of the loop, which each pass computes anew. */
  readonly computed: IrDefinitions;
}

export function bulkLoopOf(
  loop: IrLoop,
  facts: SlotFacts,
  types: ReadonlyMap<IrValueId, IrType>,
): BulkLoop | undefined {
  if (loop.params?.length) return undefined;
  const range = loopRangeOf(loop, facts);
  if (range?.step !== 1 || asVal(types.get(range.bound)!)?.kind !== "i32") return undefined;
  if (!onlyCounts(loop, range, REPEATABLE)) return undefined;
  // No function counts as one that only computes: `BulkBody` refuses all calls.
  const constants = new LoopConstants(loop, facts, types, () => undefined);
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
    const computed = new Map<IrValueId, IrInstr>();
    for (const instr of this.constants.inside) if (instr.result !== null) computed.set(instr.result, instr);
    const answer = { range: this.range, store: this.#store, tests: this.#tests, computed };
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
          // The test holds in all passes, so that the other arm may be anything: it never runs.
          return this.#holds(instr.cond) && this.#isBulk(instr.then);
        default:
          // The caller computes it in front of the loop, maybe one that has no pass.
          return REPEATABLE.has(instr.kind) && neverFails(instr, this.facts.defs);
      }
    });
  }

  /** Whether `condition` is a test of a place, which then is one of the answer. */
  #holds(condition: IrValueId): boolean {
    const test = this.facts.defs.get(condition);
    const length = test?.kind === "binary" ? testedLength(test, this.facts.defs)?.constant : undefined;
    if (test?.kind !== "binary" || length === undefined || this.#stepOf(test.lhs) !== 1) return false;
    this.#tests.push({ index: test.lhs, length });
    return true;
  }

  #sourceOf({ buffer, newValue }: IrInstrBufferSet): IrInstrBufferGet | undefined {
    const def = this.#definitionOf(newValue);
    const read = def?.kind === "binary" ? this.#withoutSign(def) : def;
    if (read?.kind !== "buffer.get") return undefined;
    return BUFFER_LAYOUTS[read.buffer.element].storage === BUFFER_LAYOUTS[buffer.element].storage ? read : undefined;
  }

  /** The read of a narrow element whose sign `loadStored` adds with two shifts. A store of its size leaves it out again. */
  #withoutSign(signed: IrInstrBinary): IrInstrBufferGet | undefined {
    const shifted = this.#definitionOf(signed.lhs);
    if (signed.op !== "js.shr_s" || shifted?.kind !== "binary" || shifted.op !== "js.shl") return undefined;
    const read = this.#definitionOf(shifted.lhs);
    if (read?.kind !== "buffer.get") return undefined;
    const { signBits } = BUFFER_LAYOUTS[read.buffer.element];
    return this.#isConstant(signed.rhs, signBits) && this.#isConstant(shifted.rhs, signBits) ? read : undefined;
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
    // Past int32 the conversion answers the end of int32, which is no index of a buffer: the test in front fails.
    if (def.op === "i32.trunc_sat_f64_s") return this.#stepOf(def.rand);
    // Only the counter: another i32 sum may wrap, and the f64 made of it then goes down.
    return def.op === "f64.convert_i32_s" && this.#isCounter(def.rand) ? 1 : undefined;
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
