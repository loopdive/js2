// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) The bodies of a program that keeps its neutral operations until its backend lowers them. They are stored
// where every other body is, typed `Instr[]`; `neutralBody` is the one place that says what they hold.

import type { Instr } from "../model/instructions.js";
import type { NeutralInstr } from "../model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";
import { checkIndex, physicalType } from "./validate-module.js";

/** A stored body of a neutral ledger, read as what it is. */
export const neutralBody = (body: readonly Instr[]): readonly NeutralInstr[] => body as readonly NeutralInstr[];

/** The instructions `NeutralInstr` leaves out. */
const BACKEND_INSTRUCTION =
  /^(?:struct|array|ref|any|extern|i31|memory|data)\.|^(?:return_)?call_ref$|^try|\.(?:load|store)/;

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
  const requireSequence = (typeIdx: number, op: string): void => {
    if (physicalType(module, typeIdx).kind !== "array") wrongKind(op);
  };
  for (const instr of body) {
    switch (instr.op) {
      case "block":
      case "loop":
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
        if (type.kind !== "struct") {
          wrongKind(instr.op);
          return;
        }
        if ("field" in instr) checkIndex(instr.field, type.fields.length, "record field");
        break;
      }
      case "sequence.new_default":
      case "sequence.new_fixed":
      case "sequence.get":
      case "sequence.get_unsigned":
      case "sequence.set":
        requireSequence(instr.type, instr.op);
        break;
      case "sequence.copy":
        requireSequence(instr.to, instr.op);
        requireSequence(instr.from, instr.op);
        break;
      case "object.is":
      case "object.as":
        physicalType(module, instr.type);
        break;
      case "object.null":
        if (instr.type !== undefined) physicalType(module, instr.type);
        break;
      default:
        if (BACKEND_INSTRUCTION.test(instr.op)) throw new Error(`${owner}: ${instr.op} is not a neutral operation`);
    }
  }
}
