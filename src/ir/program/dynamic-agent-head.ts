// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8846) The one record of the program's agent (`js.object.agent-waiters`). */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmRecord } from "./dynamic-realm-calls.js";
import { nullConst, numberConst } from "./dynamic-value-types.js";

/**
 * The elements of the head: the first waiter (null: none), the time (a Number of milliseconds, from 0), (#4365) the
 * host's scheduler of its other agents (null: none, `__js2wasm_agent_scheduler`) and (#9157) the last rejected promise
 * of a command or a program that its host enters again (null: none, `dynamic-command-failures.ts`).
 */
export const HEAD = Object.freeze({ next: 0, now: 1, scheduler: 2, rejection: 3 } as const);

/** Whether the head holds the rejected promises. (#10123) One that nobody handles ends a program on a thread of its own. */
export const holdsRejections = ({
  isCommand,
  yieldsToHost,
  sharesBytes,
}: ObjectStaticBuilders["program"]["objects"]): boolean =>
  isCommand === true || yieldsToHost === true || sharesBytes === true;

/** The agent's head into `head`; it has the last elements only in a program that needs them. */
export function agentHead(b: ObjectStaticBuilders, instr: IrInstr, head: IrValueId): IrInstr[] {
  const [none, zero, start] = [b.fresh(), b.fresh(), b.fresh()];
  const { schedulesAgents } = b.program.objects;
  const rejections = holdsRejections(b.program.objects);
  const elements = [none, start, ...(schedulesAgents || rejections ? [none] : []), ...(rejections ? [none] : [])];
  return [
    nullConst(none),
    numberConst(0, zero),
    b.intrinsic(instr, "js.number.box", [zero], start),
    ...realmRecord(b, "js.object.agent-waiters", elements, head),
  ];
}
