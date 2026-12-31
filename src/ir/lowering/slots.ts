// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The slots in which code that the lowering makes keeps a value of its own. */
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";

export interface Slot {
  read(): IrValueId;
  write(value: IrValueId): void;
}

export function newSlot(builder: IrFunctionBuilder, name: string, kind: "f64" | "i32", start?: IrValueId): Slot {
  const index = builder.declareSlot(name, { kind });
  const write = (value: IrValueId) => builder.emitSlotWrite(index, value);
  if (start !== undefined) write(start);
  return { read: () => builder.emitSlotRead(index), write };
}
