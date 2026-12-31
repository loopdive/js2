// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) The bodies of a program that keeps its neutral operations until its backend lowers them. They are stored
// where every other body is, typed `Instr[]`; this file alone says what they hold.

import type { Instr } from "../model/instructions.js";
import { walkInstructions } from "../model/instruction-walk.js";
import type { NeutralInstr } from "../model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";

/** A stored body of a neutral ledger, read as what it is. */
export const neutralBody = (body: readonly Instr[]): readonly NeutralInstr[] => body as readonly NeutralInstr[];

type Holder = "functions" | "globals" | "elements";
/** `M` with its bodies written in `I`. */
export type WithBodies<M, I> = Omit<M, Holder> & Pick<PhysicalModuleStorage<I>, Holder>;
/** (#8446) The sealed module of a neutral ledger, read as what it is. */
export const neutralProgram = <M extends PhysicalModuleStorage>(module: M) => module as WithBodies<M, NeutralInstr>;

/**
 * The instructions `NeutralInstr` leaves out. Those on memory are missing: a program that addresses memory itself
 * brings them along, and each backend passes them on. Linear memory refuses them where the memory holds its objects.
 */
const BACKEND_INSTRUCTION = /^(?:struct|array|ref|any|extern|i31|data)\.|^(?:return_)?call_ref$|^(?:try|rethrow)$/;

/** No instruction belongs to one backend. `owner` names the function or global in the refusal. */
export function assertNeutralInstructions(owner: string, body: readonly NeutralInstr[]): void {
  walkInstructions(body, ({ op }) => {
    if (BACKEND_INSTRUCTION.test(op)) throw new Error(`${owner}: ${op} is not a neutral operation`);
  });
}
