// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** (#9048) A value of unknown type in parts, a number and any other value, and the code that makes and joins them. */
import type { Side } from "../analysis/number-homes.js";
import { INTRINSIC_DEFINITIONS } from "../core/intrinsics.js";
import type { IrConst, IrInstr, IrInstrIntrinsic, IrValueId } from "../core/nodes.js";
import { irVal, type IrType } from "../core/types.js";

export const [F64, CARRIER] = [irVal({ kind: "f64" }), irVal({ kind: "externref" })];
/** What the number test answers. */
export const BOOLEAN = INTRINSIC_DEFINITIONS["js.value.is_number"].signature.result;

/** What stands for a value: where `cond` leads to `side` the number `raw`, else `rest`. */
export interface Parts {
  readonly cond: IrValueId;
  readonly side: Side;
  readonly raw: IrValueId;
  readonly rest: IrValueId;
  /** `rest` is no number, so `cond` is the number test. */
  readonly exact?: true;
}

export type Arm = readonly [instrs: readonly IrInstr[], value: IrValueId];
export type Where = Pick<IrInstr, "site">;
type Into = Pick<IrInstr, "result" | "resultType" | "site">;

/** Makes instructions with fresh values of one function. */
export class PartsCode {
  constructor(public valueCount: number) {}

  fresh(): IrValueId {
    return this.valueCount++ as IrValueId;
  }

  constant(value: IrConst, resultType: IrType, { site }: Where): Arm {
    const result = this.fresh();
    return [[{ kind: "const", value, result, resultType, site }], result];
  }

  intrinsic(id: IrInstrIntrinsic["id"], arg: IrValueId, { site }: Where): Arm {
    const result = this.fresh();
    const { version, result: resultType } = INTRINSIC_DEFINITIONS[id].signature;
    return [[{ kind: "intrinsic", id, version, args: [arg], result, resultType, site }], result];
  }

  /** `number` where `cond` leads to `side`, else `other`, into the result of `into`. */
  choose({ cond, side }: Pick<Parts, "cond" | "side">, number: Arm, other: Arm, into: Into): IrInstr {
    const [[then, thenValue], [otherwise, elseValue]] = side === "then" ? [number, other] : [other, number];
    const { result, resultType, site } = into;
    return { kind: "if", cond, then, thenValue, else: otherwise, elseValue, result, resultType, site };
  }

  /** The number that `value` is where `cond` holds. */
  numberWhere(cond: IrValueId, value: IrValueId, where: Where): Arm {
    const unboxed = this.intrinsic("js.number.unbox", value, where);
    const zero = this.constant({ kind: "f64", value: 0 }, F64, where);
    const result = this.fresh();
    return [
      [this.choose({ cond, side: "then" }, unboxed, zero, { result, resultType: F64, site: where.site })],
      result,
    ];
  }

  /** The value in `parts` as one again, at the end of `out`. */
  whole(parts: Parts, where: Where, out: IrInstr[]): IrValueId {
    const box = this.intrinsic("js.number.box", parts.raw, where);
    const result = this.fresh();
    out.push(this.choose(parts, box, [[], parts.rest], { result, resultType: CARRIER, site: where.site }));
    return result;
  }
}
