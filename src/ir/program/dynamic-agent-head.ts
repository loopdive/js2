// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8846) The one record of the program's agent (`js.object.agent-waiters`), and how a record's elements are set. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, vectorOf } from "./dynamic-realm-calls.js";
import { nullConst, numberConst } from "./dynamic-value-types.js";

/**
 * The elements of the head: the first waiter (null: none), the time (a Number of milliseconds, from 0), (#4365) the
 * host's scheduler of its other agents (null: none, `__js2wasm_agent_scheduler`) and (#9157) the last rejected promise
 * of a command (null: none, `dynamic-command-failures.ts`).
 */
export const HEAD = Object.freeze({ next: 0, now: 1, scheduler: 2, rejection: 3 } as const);

export const setElement = (b: ObjectStaticBuilders, record: IrValueId, index: number, value: IrValueId): IrInstr[] => {
  const position = b.fresh();
  return [numberConst(index, position), realmCall("js.object.promise-record-set", [record, position, value])];
};

/** The agent's head into `head`; it has the last elements only in a program that needs them. */
export function agentHead(b: ObjectStaticBuilders, instr: IrInstr, head: IrValueId): IrInstr[] {
  const [none, zero, start, initial] = Array.from({ length: 4 }, b.fresh) as [
    IrValueId,
    IrValueId,
    IrValueId,
    IrValueId,
  ];
  const { schedulesAgents, isCommand } = b.program.objects;
  const elements = [none, start, ...(schedulesAgents || isCommand ? [none] : []), ...(isCommand ? [none] : [])];
  return [
    nullConst(none),
    numberConst(0, zero),
    b.intrinsic(instr, "js.number.box", [zero], start),
    ...vectorOf(b, elements, initial),
    realmCall("js.object.agent-waiters", [initial], head),
  ];
}
