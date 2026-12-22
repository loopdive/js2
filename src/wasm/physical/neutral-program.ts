// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) The bodies of a program that keeps its neutral operations until its backend lowers them. They are stored
// where every other body is, typed `Instr[]`; this file alone says what they hold.

import type { Instr } from "../model/instructions.js";
import { ANY_OBJECT, COMPARABLE_OBJECT, type NeutralInstr, SMALL_INTEGER } from "../model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";
import { checkIndex, physicalFunctionIndex, physicalType } from "./validate-module.js";

/** A stored body of a neutral ledger, read as what it is. */
export const neutralBody = (body: readonly Instr[]): readonly NeutralInstr[] => body as readonly NeutralInstr[];

type Holder = "functions" | "globals" | "elements";
/** `M` with its bodies written in `I`. */
export type WithBodies<M, I> = Omit<M, Holder> & Pick<PhysicalModuleStorage<I>, Holder>;
/** (#8446) The sealed module of a neutral ledger, read as what it is. */
export const neutralProgram = <M extends PhysicalModuleStorage>(module: M) => module as WithBodies<M, NeutralInstr>;

const UNDECLARED_TYPES: ReadonlySet<number> = new Set([ANY_OBJECT, COMPARABLE_OBJECT, SMALL_INTEGER]);
/** The instructions `NeutralInstr` leaves out. */
const BACKEND_INSTRUCTION =
  /^(?:struct|array|ref|any|extern|i31|memory|data)\.|^(?:return_)?call_ref$|^(?:try|rethrow)$|\.(?:load|store)/;

/**
 * No instruction belongs to one backend, and every object operation names a declared type of its kind. `owner` names
 * the function or global in the refusal.
 */
export function assertNeutralInstructions(
  module: PhysicalModuleStorage,
  owner: string,
  body: readonly NeutralInstr[],
): void {
  const wrongKind = (op: string): never => {
    throw new Error(`${owner}: ${op} names a type of another kind`);
  };
  const requireKind = (kind: "array" | "func", typeIdx: number, op: string): void => {
    if (physicalType(module, typeIdx).kind !== kind) wrongKind(op);
  };
  for (const instr of body) {
    switch (instr.op) {
      case "block":
      case "loop":
      case "try_table":
        assertNeutralInstructions(module, owner, instr.body);
        break;
      case "if":
        assertNeutralInstructions(module, owner, instr.then);
        if (instr.else) assertNeutralInstructions(module, owner, instr.else);
        break;
      case "record.new":
      case "record.get":
      case "record.set": {
        const type = physicalType(module, instr.type);
        if (type.kind !== "struct") return wrongKind(instr.op);
        if ("field" in instr) checkIndex(instr.field, type.fields.length, "record field");
        break;
      }
      case "sequence.new":
      case "sequence.new_default":
      case "sequence.new_fixed":
      case "sequence.get":
      case "sequence.get_unsigned":
      case "sequence.set":
      case "sequence.fill":
        requireKind("array", instr.type, instr.op);
        break;
      case "sequence.copy":
        requireKind("array", instr.to, instr.op);
        requireKind("array", instr.from, instr.op);
        break;
      case "object.is":
      case "object.as":
      case "object.null":
        if (instr.type !== undefined && !UNDECLARED_TYPES.has(instr.type)) physicalType(module, instr.type);
        break;
      case "function.value":
        physicalFunctionIndex(module, instr.function);
        break;
      case "function.call":
        requireKind("func", instr.type, instr.op);
        break;
      default:
        if (BACKEND_INSTRUCTION.test(instr.op)) throw new Error(`${owner}: ${instr.op} is not a neutral operation`);
    }
  }
}
