// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrFunctionBuilder } from "../builder.js";
import { irVal, type IrValueId } from "../nodes.js";

const I32 = irVal({ kind: "i32" });

/** The index of the clause that matches: `when` notes it, and `read` gives -1 where none did. */
export function clauseMatch(builder: IrFunctionBuilder) {
  const slot = builder.declareSlot("__switch_match", { kind: "i32" });
  const note = (clause: number) => builder.emitSlotWrite(slot, builder.emitConst({ kind: "i32", value: clause }, I32));
  note(-1);
  return {
    when: (cond: IrValueId, clause: number, otherwise: () => void): void =>
      builder.emitIfStmt({
        cond,
        then: builder.collectBodyInstrs(() => note(clause)),
        else: builder.collectBodyInstrs(otherwise),
      }),
    read: () => builder.emitSlotRead(slot),
  };
}
export type ClauseMatch = ReturnType<typeof clauseMatch>;
