// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9690) The access of a property that a global holds too (`kept-properties.ts`). */
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { emitF64Hole, emitF64IsHole } from "../numeric/f64-undefined-marker.js";
import type { KeptHome } from "./kept-properties.js";
import { kept, type MemberSite, namedKey } from "./sealed-members.js";
import { F64, I32 } from "./sealed-shapes.js";
import { unboxed } from "./sealed-values.js";

/** (#9690) The read of a property that a global holds from the first read until the next store. */
export class KeptMember implements MemberSite {
  constructor(
    private readonly key: string,
    private readonly home: KeptHome,
  ) {}

  /** What the next read looks up again. */
  static forget(builder: IrFunctionBuilder, { global, isNumber }: KeptHome): void {
    builder.emitGlobalSet(global, isNumber ? emitF64Hole(builder) : builder.emitDynUndefined());
  }

  read(builder: IrFunctionBuilder, receiver: IrValueId): IrValueId {
    const { global, isNumber } = this.home;
    const find = () => builder.emitDynMemberGet(receiver, namedKey(builder, this.key));
    if (!isNumber) return kept(builder, global, find);
    const isThere = (value: IrValueId) => builder.emitUnary("i32.eqz", emitF64IsHole(builder, value), I32);
    return kept(builder, global, () => builder.emitQuietNumber(unboxed(builder, find(), F64)), isThere, F64);
  }

  readDynamic(builder: IrFunctionBuilder, receiver: IrValueId): IrValueId {
    return this.read(builder, receiver);
  }

  write(): never {
    throw new Error("a store in a kept property is a plain assignment");
  }
}
