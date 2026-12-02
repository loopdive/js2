// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { CompiledRegExpLiteralTable } from "../../runtime/contracts/regexp-bytecode.js";
import { irIntrinsicFuncRef } from "../core/callable-bindings.js";
import { forEachInstrDeep, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";
import { preparedIrDataMismatch } from "./data.js";
import { PreparedIrProgramInvariantError } from "./errors.js";

const createRegExp = irIntrinsicFuncRef("js.object.create-regexp");

/** Recheck the ordered table and actual selector occurrences before resource planning. */
export function assertRegExpLiteralSupport(functions: readonly IrFunction[], table: CompiledRegExpLiteralTable): void {
  const fail = (detail: string): never => {
    throw new PreparedIrProgramInvariantError("invalid-prepared-data", "regexp literal support: " + detail);
  };
  if (table.kind !== "compiled" || !Array.isArray(table.rows) || !Array.isArray(table.selectors))
    fail("invalid table population");
  const selectors: number[] = [];
  for (const fn of functions) {
    const definitions = new Map<IrValueId, IrInstr>();
    const calls: Extract<IrInstr, { kind: "call" }>[] = [];
    for (const block of fn.blocks) {
      for (const root of block.instrs) {
        forEachInstrDeep(root, (instruction) => {
          if (instruction.result !== null) definitions.set(instruction.result, instruction);
          if (
            instruction.kind === "call" &&
            instruction.target.binding.kind === "intrinsic" &&
            instruction.target.binding.symbol === "js.object.create-regexp"
          )
            calls.push(instruction);
        });
      }
    }
    for (const call of calls) {
      const definition = call.args.length === 1 ? definitions.get(call.args[0]!) : undefined;
      if (
        definition?.kind !== "const" ||
        definition.value.kind !== "i32" ||
        preparedIrDataMismatch(call.target, createRegExp) !== undefined
      )
        fail("unproved constructor selector");
      const value = (definition as Extract<IrInstr, { kind: "const" }>).value;
      if (value.kind !== "i32" || !Number.isSafeInteger(value.value) || value.value < 0 || !table.rows[value.value])
        fail("selector outside the literal table");
      selectors.push((value as { readonly value: number }).value);
    }
  }
  if (selectors.length === 0 || preparedIrDataMismatch(selectors, table.selectors) !== undefined)
    fail("stale constructor occurrences");
}

// Typed preparation records the exact, immutable table after checking the compiler output.
const verifiedTables = new WeakSet<CompiledRegExpLiteralTable>();

export function recordVerifiedRegExpLiteralTable(table: CompiledRegExpLiteralTable): void {
  verifiedTables.add(table);
}

export function assertVerifiedRegExpLiteralTable(table: CompiledRegExpLiteralTable | undefined): void {
  if (table !== undefined && !verifiedTables.has(table))
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      "regexp literal support: unverified bytecode table",
    );
}
