// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a pass emits to compute with numbers in a function that it rewrites (#8891, #9313, #9356). */
import { INTRINSIC_DEFINITIONS } from "../core/intrinsics.js";
import {
  asValueId,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrBufferValue,
  type IrInstrCall,
  type IrInstrClassInstanceOf,
  type IrInstrConst,
  type IrInstrIf,
  type IrInstrIntrinsic,
  type IrInstrSelect,
  type IrInstrSlotRead,
  type IrInstrUnary,
  type IrInstrVecLen,
  type IrValueId,
} from "../core/nodes.js";
import { irVal, type IrType } from "../core/types.js";
import type { PackedFunction } from "../packed/packed-function.js";

export const I32 = irVal({ kind: "i32" });
export const I64 = irVal({ kind: "i64" });
export const F64 = irVal({ kind: "f64" });

/** An instruction, or one that has yet to get its answer. */
export type Computation =
  | IrInstr
  | Pick<IrInstrBinary, "kind" | "op" | "lhs" | "rhs">
  | Pick<IrInstrBufferValue, "kind" | "buffer">
  | Pick<IrInstrCall, "kind" | "target" | "args">
  | Pick<IrInstrClassInstanceOf, "kind" | "value" | "targetShape">
  | Pick<IrInstrConst, "kind" | "value">
  | Pick<IrInstrIf, "kind" | "cond" | "then" | "thenValue" | "else" | "elseValue">
  | Pick<IrInstrSelect, "kind" | "condition" | "whenTrue" | "whenFalse">
  | Pick<IrInstrSlotRead, "kind" | "slotIndex">
  | Pick<IrInstrUnary, "kind" | "op" | "rand">
  | Pick<IrInstrVecLen, "kind" | "vec" | "integer">;

type Placed = Pick<IrInstr, "site">;

/** `result`, which the operation `id` of the runtime answers for `value`. */
export function intrinsicOf(
  id: IrInstrIntrinsic["id"],
  value: IrValueId,
  result: IrValueId,
  { site }: Placed,
): IrInstrIntrinsic {
  const { version, result: resultType } = INTRINSIC_DEFINITIONS[id].signature;
  return { kind: "intrinsic", id, version, args: [value], result, resultType, site };
}

/** Where new instructions go: a list of objects, or a buffer of a function that is changed in place. */
export interface InstrSink {
  push(instr: IrInstr): unknown;
}

/** Emits what computes new values, each for the instruction whose place in the source it gets. */
export class NewValues {
  /** `valueCount` of the function, which grows with each value. */
  constructor(public valueCount: number) {}

  next(): IrValueId {
    return asValueId(this.valueCount++);
  }

  word(computation: Computation, user: Placed, out: InstrSink): IrValueId {
    return this.define(computation, I32, user, out);
  }

  /** An i64. */
  wide(computation: Computation, user: Placed, out: InstrSink): IrValueId {
    return this.define(computation, I64, user, out);
  }

  number(computation: Computation, user: Placed, out: InstrSink): IrValueId {
    return this.define(computation, F64, user, out);
  }

  constantWord(value: number, user: Placed, out: InstrSink): IrValueId {
    return this.word({ kind: "const", value: { kind: "i32", value } }, user, out);
  }

  constantWide(value: bigint, user: Placed, out: InstrSink): IrValueId {
    return this.wide({ kind: "const", value: { kind: "i64", value } }, user, out);
  }

  constantNumber(value: number, user: Placed, out: InstrSink): IrValueId {
    return this.number({ kind: "const", value: { kind: "f64", value } }, user, out);
  }

  /** Whether all of `tests` hold, of which there is one at least. */
  all(tests: readonly IrValueId[], user: Placed, out: InstrSink): IrValueId {
    return tests.reduce((lhs, rhs) => this.word({ kind: "binary", op: "i32.and", lhs, rhs }, user, out));
  }

  /** Whether two f64 are the same one, also `-0` or a NaN. */
  haveSameBits(left: IrValueId, right: IrValueId, user: Placed, out: InstrSink): IrValueId {
    const bitsOf = (rand: IrValueId) => this.wide({ kind: "unary", op: "i64.reinterpret_f64", rand }, user, out);
    return this.word({ kind: "binary", op: "i64.eq", lhs: bitsOf(left), rhs: bitsOf(right) }, user, out);
  }

  /** What the operation `id` of the runtime answers for `value`. */
  intrinsic(id: IrInstrIntrinsic["id"], value: IrValueId, user: Placed, out: InstrSink): IrValueId {
    const result = this.next();
    out.push(intrinsicOf(id, value, result, user));
    return result;
  }

  define(computation: Computation, resultType: IrType, { site }: Placed, out: InstrSink): IrValueId {
    const result = this.next();
    out.push({ ...computation, result, resultType, site } as IrInstr);
    return result;
  }
}

/** The same for a function that is changed in place, which counts its values itself. */
export class PackedNewValues extends NewValues {
  constructor(private readonly packed: PackedFunction) {
    super(packed.valueCount);
  }

  override next(): IrValueId {
    return asValueId(this.packed.newValue());
  }
}
