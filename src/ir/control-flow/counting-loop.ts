// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrFunctionBuilder } from "../builder.js";
import { irVal, type IrValueId } from "../nodes.js";

const F64 = irVal({ kind: "f64" });

/**
 * `for (count = 0; proceeds(count); count++) body(count)` over an f64 slot of its own named `name`: a loop the
 * lowering writes itself, over a run-time number of rounds. `count()` reads the slot where it is called.
 */
export function emitCountingLoop(
  builder: IrFunctionBuilder,
  name: string,
  proceeds: (count: () => IrValueId) => IrValueId,
  body: (count: () => IrValueId) => void,
): void {
  const slot = builder.declareSlot(name, { kind: "f64" });
  const count = () => builder.emitSlotRead(slot);
  builder.emitSlotWrite(slot, builder.emitConst({ kind: "f64", value: 0 }, F64));
  let condValue!: IrValueId;
  const cond = builder.collectBodyInstrs(() => {
    condValue = proceeds(count);
  });
  const round = builder.collectBodyInstrs(() => body(count));
  const update = builder.collectBodyInstrs(() => {
    const one = builder.emitConst({ kind: "f64", value: 1 }, F64);
    builder.emitSlotWrite(slot, builder.emitBinary("f64.add", count(), one, F64));
  });
  builder.emitForLoop({ cond, condValue, body: round, update, loopLabel: builder.freshLoopLabel() });
}
