// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a pass emits to compute with numbers in a function that it rewrites (#8891, #9313, #9356). */
import {
  asValueId,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrConst,
  type IrInstrIf,
  type IrInstrSelect,
  type IrInstrSlotRead,
  type IrInstrUnary,
  type IrInstrVecLen,
  type IrValueId,
} from "../core/nodes.js";
import { irVal, type IrType } from "../core/types.js";

export const I32 = irVal({ kind: "i32" });
export const I64 = irVal({ kind: "i64" });
export const F64 = irVal({ kind: "f64" });

/** An instruction, or one that has yet to get its answer. */
export type Computation =
  | IrInstr
  | Pick<IrInstrBinary, "kind" | "op" | "lhs" | "rhs">
  | Pick<IrInstrConst, "kind" | "value">
  | Pick<IrInstrIf, "kind" | "cond" | "then" | "thenValue" | "else" | "elseValue">
  | Pick<IrInstrSelect, "kind" | "condition" | "whenTrue" | "whenFalse">
  | Pick<IrInstrSlotRead, "kind" | "slotIndex">
  | Pick<IrInstrUnary, "kind" | "op" | "rand">
  | Pick<IrInstrVecLen, "kind" | "vec" | "integer">;

type Placed = Pick<IrInstr, "site">;

/** Emits what computes new values, each for the instruction whose place in the source it gets. */
export class NewValues {
  /** `valueCount` of the function, which grows with each value. */
  constructor(public valueCount: number) {}

  next(): IrValueId {
    return asValueId(this.valueCount++);
  }

  word(computation: Computation, user: Placed, out: IrInstr[]): IrValueId {
    return this.define(computation, I32, user, out);
  }

  /** An i64. */
  wide(computation: Computation, user: Placed, out: IrInstr[]): IrValueId {
    return this.define(computation, I64, user, out);
  }

  number(computation: Computation, user: Placed, out: IrInstr[]): IrValueId {
    return this.define(computation, F64, user, out);
  }

  constantWord(value: number, user: Placed, out: IrInstr[]): IrValueId {
    return this.word({ kind: "const", value: { kind: "i32", value } }, user, out);
  }

  constantWide(value: bigint, user: Placed, out: IrInstr[]): IrValueId {
    return this.wide({ kind: "const", value: { kind: "i64", value } }, user, out);
  }

  constantNumber(value: number, user: Placed, out: IrInstr[]): IrValueId {
    return this.number({ kind: "const", value: { kind: "f64", value } }, user, out);
  }

  define(computation: Computation, resultType: IrType, { site }: Placed, out: IrInstr[]): IrValueId {
    const result = this.next();
    out.push({ ...computation, result, resultType, site } as IrInstr);
    return result;
  }
}
