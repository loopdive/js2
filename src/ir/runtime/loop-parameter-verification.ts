// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { forEachInstrDeep, type IrInstr, type IrLoopCarried, type IrValueId } from "../core/nodes.js";
import { irTypeEquals, type IrType } from "../core/types.js";
import type { PreparedIrFunction as IrFunction } from "./contracts/prepared.js";
import type { IrVerifyError } from "./verify.js";

/**
 * (#9053) A loop has one entry value and one next value for each parameter, both of the parameter's type, and a
 * parameter stands in the `params` of a loop only. The scope walk checks that they are defined before
 * their use, and like for every other value not that each way there defines them.
 */
export function verifyLoopParameters(
  func: IrFunction,
  types: ReadonlyMap<IrValueId, IrType>,
  errors: IrVerifyError[],
): void {
  for (const block of func.blocks) {
    const report = (message: string): void => {
      errors.push({ message, func: func.name, block: block.id as number });
    };
    const ofLoops = new Set<IrInstr>();
    const visit = (instr: IrInstr): void => {
      if (instr.kind === "while.loop" || instr.kind === "for.loop") {
        instr.params?.forEach((param) => ofLoops.add(param));
        verifyCarried(instr, types, (message) => report(`${instr.kind} ${message}`));
      } else if (instr.kind === "loop.param" && !ofLoops.has(instr)) {
        report(`loop.param ${instr.result} is not in the parameters of a loop`);
      }
    };
    for (const root of block.instrs) forEachInstrDeep(root, visit);
  }
}

function verifyCarried(
  { params = [], inits = [], nexts = [] }: IrLoopCarried,
  types: ReadonlyMap<IrValueId, IrType>,
  report: (message: string) => void,
): void {
  if (inits.length !== params.length || nexts.length !== params.length)
    report(`has ${params.length} parameters, ${inits.length} inits and ${nexts.length} nexts`);
  params.forEach(({ result, resultType }, index) => {
    if (result === null || resultType === null) {
      report(`parameter ${index} has no value`);
      return;
    }
    for (const value of [inits[index], nexts[index]]) {
      const type = value === undefined ? undefined : types.get(value);
      if (type && !irTypeEquals(type, resultType)) report(`parameter ${index} is carried as another type`);
    }
  });
}
