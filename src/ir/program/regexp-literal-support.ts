// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { CompiledRegExpLiteralTable } from "../../runtime/contracts/regexp-bytecode.js";
import { irIntrinsicFuncRef } from "../core/callable-bindings.js";
import type { IrFuncRef, IrFunction, IrInstr, IrInstrRegExpLiteral, IrValueId } from "../core/nodes.js";
import { forEachBodyInstruction } from "../core/node-questions.js";
import { forgetManyAnswers } from "../analysis/function-answers.js";
import { functionContents } from "../analysis/function-contents.js";
import { preparedIrDataMismatch } from "./data.js";
import { PreparedIrProgramInvariantError } from "./errors.js";

const [CREATE, SHARED] = ["js.object.create-regexp", "js.object.shared-regexp"] as const;
/** What a RegExp literal calls with its row of the table, by its symbol. */
const CONSTRUCTORS = new Map<string, IrFuncRef>([CREATE, SHARED].map((symbol) => [symbol, irIntrinsicFuncRef(symbol)]));
export const regExpLiteralConstructor = ({ shared }: Pick<IrInstrRegExpLiteral, "shared">): IrFuncRef =>
  CONSTRUCTORS.get(shared ? SHARED : CREATE)!;

type IrCall = Extract<IrInstr, { kind: "call" }>;

const fail: (detail: string) => never = (detail) => {
  throw new PreparedIrProgramInvariantError("invalid-prepared-data", "regexp literal support: " + detail);
};

/** The row of `table` that the only operand of `call` names. */
function selectorOf(
  call: IrCall,
  definitions: ReadonlyMap<IrValueId, IrInstr>,
  { rows }: CompiledRegExpLiteralTable,
): number {
  const definition = call.args.length === 1 ? definitions.get(call.args[0]!) : undefined;
  if (definition?.kind !== "const" || definition.value.kind !== "i32") fail("unproved constructor selector");
  const { value } = definition.value;
  if (!Number.isSafeInteger(value) || value < 0 || value >= rows.length || !Object.hasOwn(rows, value) || !rows[value])
    fail("selector outside the literal table");
  return value;
}

function constructorSelectors(functions: readonly IrFunction[], table: CompiledRegExpLiteralTable): readonly number[] {
  if (table.kind !== "compiled" || !Array.isArray(table.rows) || !Array.isArray(table.selectors))
    fail("invalid table population");
  const selectors: number[] = [];
  for (const fn of functions) {
    forgetManyAnswers();
    const calls: IrCall[] = [];
    for (const call of functionContents(fn).ofKind("call")) {
      if (call.target.binding.kind !== "intrinsic") continue;
      const maker = CONSTRUCTORS.get(call.target.binding.symbol);
      if (!maker) continue;
      if (preparedIrDataMismatch(call.target, maker) !== undefined) fail("unproved constructor selector");
      calls.push(call);
    }
    if (!calls.length) continue;
    const definitions = new Map<IrValueId, IrInstr>();
    forEachBodyInstruction(fn, (instruction) => {
      if (instruction.result !== null) definitions.set(instruction.result, instruction);
    });
    for (const call of calls) selectors.push(selectorOf(call, definitions, table));
  }
  return selectors;
}

/** Whether `functions` still make a RegExp from a row of `table`. */
export const usesRegExpLiterals = (functions: readonly IrFunction[], table: CompiledRegExpLiteralTable): boolean =>
  constructorSelectors(functions, table).length > 0;

export type RegExpLiteralValidationPhase = "source" | "optimized";

// Typed preparation authenticates the unchanged bytecode table and the optimized selector occurrences separately.
const verifiedTables = new WeakMap<CompiledRegExpLiteralTable, readonly number[]>();

export function assertRegExpLiteralSupport(
  functions: readonly IrFunction[],
  table: CompiledRegExpLiteralTable,
  phase: RegExpLiteralValidationPhase = "source",
): void {
  const selectors = constructorSelectors(functions, table);
  const expected = phase === "source" ? table.selectors : verifiedTables.get(table);
  // Before the middle end every source occurrence must be exact. Its passes may copy or discard occurrences, but
  // every surviving call must still use an authenticated row. Consumer replay checks the issued optimized list.
  if (
    (phase === "source" && selectors.length === 0) ||
    (expected !== undefined && preparedIrDataMismatch(selectors, expected) !== undefined)
  )
    fail("stale constructor occurrences");
}

export function recordVerifiedRegExpLiteralTable(
  table: CompiledRegExpLiteralTable,
  functions: readonly IrFunction[],
): void {
  verifiedTables.set(table, Object.freeze(constructorSelectors(functions, table)));
}

export function assertVerifiedRegExpLiteralTable(table: CompiledRegExpLiteralTable | undefined): void {
  if (table !== undefined && !verifiedTables.has(table)) fail("unverified bytecode table");
}
