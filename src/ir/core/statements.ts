// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The instructions that a function's slots and its structured control flow are made of, for whoever adds some (#9479). */
import type { IrInstr, IrInstrIf, IrInstrIfStmt, IrLabelId, IrValueId } from "./nodes.js";
import { type IrType, irVal } from "./types.js";

/** What an instruction without an answer has in the place of it. */
export const NOTHING = { result: null, resultType: null } as const;

const NUMBER = irVal({ kind: "f64" });

/** The read of the slot `slotIndex` (of type `resultType`, a number by default) into `result`. */
export const readSlot = (slotIndex: number, result: IrValueId, resultType: IrType = NUMBER): IrInstr => ({
  kind: "slot.read",
  slotIndex,
  result,
  resultType,
});

/** The write of `value` into the slot `slotIndex`. */
export const writeSlot = (slotIndex: number, value: IrValueId): IrInstr => ({
  kind: "slot.write",
  slotIndex,
  value,
  ...NOTHING,
});

/** `if (cond) then else otherwise` as a statement. */
export const statementIf = (
  cond: IrValueId,
  then: readonly IrInstr[],
  otherwise: readonly IrInstr[] = [],
): IrInstr => ({ kind: "if.stmt", cond, then, else: otherwise, ...NOTHING });

/** `choice` as a statement whose arms assign its value to the slot `slotIndex`, and what reads the slot behind it. */
export function choiceInSlot(choice: IrInstrIf, slotIndex: number): { statement: IrInstrIfStmt; read: IrInstr } {
  const { thenValue, elseValue, result, resultType, ...rest } = choice;
  const { site } = rest;
  const arm = (body: readonly IrInstr[], value: IrValueId) => [...body, { ...writeSlot(slotIndex, value), site }];
  return {
    statement: {
      ...rest,
      kind: "if.stmt",
      then: arm(rest.then, thenValue),
      else: arm(rest.else, elseValue),
      ...NOTHING,
    },
    read: { ...readSlot(slotIndex, result!, resultType!), site },
  };
}

/** `label: { body }`, which `leave(label)` jumps out of. */
export const labeledBlock = (label: IrLabelId, body: readonly IrInstr[]): IrInstr => ({
  kind: "labeled.block",
  label,
  body,
  ...NOTHING,
});

/** The jump out of the block or the loop with `label`. */
export const leave = (label: IrLabelId): IrInstr => ({
  kind: "br.label",
  label,
  mode: "break",
  ...NOTHING,
});
