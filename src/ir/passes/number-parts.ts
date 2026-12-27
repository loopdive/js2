// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** (#9048) A value of unknown type in parts, a number and any other value, and the code that makes and joins them. */
import { THEN, type Side } from "../analysis/number-homes.js";
import { INTRINSIC_DEFINITIONS } from "../core/intrinsics.js";
import type { IrConst, IrInstr, IrInstrIntrinsic, IrValueId } from "../core/nodes.js";
import { irVal, type IrType } from "../core/types.js";
import { readInstruction, type BufferWriter } from "../packed/buffer-writer.js";
import { addAround } from "../packed/edits.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { intrinsicOf } from "./new-values.js";

export const [F64, CARRIER] = [irVal({ kind: "f64" }), irVal({ kind: "externref" })];
/** What the number test answers. */
export const BOOLEAN = INTRINSIC_DEFINITIONS["js.value.is_number"].signature.result;

/** What stands for a value: where `cond` leads to `side` the number `raw`, else `rest`. */
export interface Parts {
  readonly cond: number;
  readonly side: Side;
  readonly raw: number;
  readonly rest: number;
  /** `rest` is no number, so `cond` is the number test. */
  readonly exact?: true;
}

/** The buffer that starts with `first`, or none, and the value it leaves. */
export interface Arm {
  readonly first: number;
  readonly value: number;
}
export const justValue = (value: number): Arm => ({ first: NONE, value });
export type Where = Pick<IrInstr, "site">;
type Into = Pick<IrInstr, "resultType" | "site"> & { readonly result: number };

/** Makes instructions with new values of one function. They stand in no buffer yet. */
export class PartsCode {
  constructor(private readonly packed: PackedFunction) {}

  constant(value: IrConst, resultType: IrType, { site }: Where): Arm {
    const result = this.packed.newValue();
    return this.#single({ kind: "const", value, result: result as IrValueId, resultType, site }, result);
  }

  intrinsic(id: IrInstrIntrinsic["id"], arg: number, where: Where): Arm {
    const result = this.packed.newValue();
    return this.#single(intrinsicOf(id, arg as IrValueId, result as IrValueId, where), result);
  }

  #single(object: IrInstr, value: number): Arm {
    return { first: readInstruction(this.packed, object), value };
  }

  /** `number` where `cond` leads to `side`, else `other`, into the result of `into`. */
  choose({ cond, side }: Pick<Parts, "cond" | "side">, number: Arm, other: Arm, into: Into): number {
    const [then, otherwise] = side === THEN ? [number, other] : [other, number];
    const { result, resultType, site } = into;
    const branch = {
      kind: "if",
      cond: cond as IrValueId,
      then: [],
      thenValue: then.value as IrValueId,
      else: [],
      elseValue: otherwise.value as IrValueId,
      result: result as IrValueId,
      resultType,
      site,
    } as const;
    return addAround(this.packed, branch, then.first, otherwise.first);
  }

  /** The number that `value` is where `cond` holds. */
  numberWhere(cond: number, value: number, where: Where): Arm {
    const unboxed = this.intrinsic("js.number.unbox", value, where);
    const zero = this.constant({ kind: "f64", value: 0 }, F64, where);
    const result = this.packed.newValue();
    const into = { result, resultType: F64, site: where.site };
    return { first: this.choose({ cond, side: THEN }, unboxed, zero, into), value: result };
  }

  /** The value in `parts` as one again, at the end of `out`. */
  whole(parts: Parts, where: Where, out: BufferWriter): number {
    const box = this.intrinsic("js.number.box", parts.raw, where);
    const result = this.packed.newValue();
    out.add(this.choose(parts, box, justValue(parts.rest), { result, resultType: CARRIER, site: where.site }));
    return result;
  }
}
