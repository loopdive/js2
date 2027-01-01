// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { namedKey } from "../dynamic/named-keys.js";
import { throwIfNullish } from "./present-values.js";
import type { MemberSite } from "./sealed-members.js";

/** (#10835) The read of a property that no receiver has (`absent-reads.ts`). Null and undefined throw all the same. */
export class AbsentMember implements MemberSite {
  constructor(private readonly key: string) {}

  read(builder: IrFunctionBuilder, receiver: IrValueId): IrValueId {
    throwIfNullish(builder, receiver, () => void builder.emitDynMemberGet(receiver, namedKey(builder, this.key)));
    return builder.emitDynUndefined();
  }

  readDynamic(builder: IrFunctionBuilder, receiver: IrValueId): IrValueId {
    return this.read(builder, receiver);
  }

  write(): never {
    throw new Error("an absent property is only read");
  }
}
