// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Whether control comes to the end of instructions, as opposed to jumping away. */
import { forEachInstrDeep, type IrInstr, type IrLabelId } from "../../core/nodes.js";

export function isEndless({ cond }: Extract<IrInstr, { kind: "while.loop" }>): boolean {
  const [only, ...others] = cond;
  return others.length === 0 && only?.kind === "const" && only.value.kind === "i32" && only.value.value !== 0;
}

export function completes(instructions: readonly IrInstr[]): boolean {
  const last = instructions.at(-1);
  switch (last?.kind) {
    case "br.label":
    case "early.return":
      return false;
    case "if.stmt":
      return completes(last.then) || completes(last.else);
    case "labeled.block":
      return completes(last.body) || leaves(last.body, last.label);
    case "while.loop":
      return !isEndless(last) || leaves(last.body, last.loopLabel);
    default:
      return true;
  }
}

function leaves(instructions: readonly IrInstr[], label: IrLabelId | undefined): boolean {
  let found = false;
  const visit = (instruction: IrInstr) => {
    found ||= instruction.kind === "br.label" && instruction.mode === "break" && instruction.label === label;
  };
  for (const instruction of instructions) forEachInstrDeep(instruction, visit);
  return found;
}
