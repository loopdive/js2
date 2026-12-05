// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#2952 slice 6b, #7354 L0b) Prepare the discriminant and the tests for the existing switch ladder.
 * The dense Prepared carrier case produces an exact signed key for the branch table. Other carrier and string
 * comparisons produce a clause index, with -1 taking the ladder's no-match target.
 */
import { ts } from "../ts-api.js";
import type { IrFunctionBuilder } from "./builder.js";
import { switchTableRange } from "./core/switch-table.js";
import { asVal, irDynamic, irVal, type IrType, type IrValueId } from "./nodes.js";
import { irBool } from "./boolean-brand.js";
import { demoteToLegacy, IrUnsupportedError } from "./outcomes.js";
import { carrierOperand, onPreparedDynamicLane, type FunctionObjectLoweringHost } from "./function-object-lowering.js";
import { stringCaseTestValue, switchCaseTests } from "./switch-case-tests.js";

const I32 = irVal({ kind: "i32" });
const F64 = irVal({ kind: "f64" });

/** The value and the ordered tests the ladder dispatches on. */
export interface SwitchDiscriminant {
  readonly disc: IrValueId;
  readonly tests: readonly (number | null)[];
}

/**
 * Lower the discriminant once (§14.12.9 step 1), with the hint the tests imply. Numeric literal tests compare an i32/f64
 * discriminant directly; string literal tests compare a string one by `string.eq`. Prepared carrier dispatch selects
 * a table key for dense signed literal tests. Its Number check also distinguishes raw i32 Booleans from Numbers.
 * Mixed and non-literal tests retain ordered carrier comparisons.
 */
export function switchDiscriminant(
  stmt: ts.SwitchStatement,
  host: FunctionObjectLoweringHost,
  lowerDisc: (hint: IrType) => IrValueId,
): SwitchDiscriminant {
  // The selector's own predicate: the Prepared path has no selector, and the string dispatch skips non-literals.
  const caseTests = switchCaseTests(stmt);
  const lane = onPreparedDynamicLane(host);
  if (caseTests.kind === "rejected" && (!lane || caseTests.reason === "switch-multiple-defaults"))
    throw new IrUnsupportedError(
      "body-shape-rejected",
      "build",
      `ir/from-ast: ${caseTests.reason} in ${host.funcName}`,
    );
  const hint =
    caseTests.kind === "string"
      ? { kind: "string" as const }
      : caseTests.kind === "numeric"
        ? irVal({ kind: "f64" })
        : irDynamic();
  const disc = lowerDisc(hint);
  const discType = host.builder.typeOf(disc);
  const discKind = asVal(discType)?.kind ?? discType.kind;
  const builder = host.builder;
  const byIndex = (value: IrValueId): SwitchDiscriminant => ({
    disc: value,
    tests: stmt.caseBlock.clauses.map((clause, index) => (ts.isCaseClause(clause) ? index : null)),
  });
  if (caseTests.kind === "string" && discKind === "string") return byIndex(stringDispatch(disc, stmt, builder));
  const tests = caseTests.kind === "numeric" ? caseTests.tests : undefined;
  if (tests && (discKind === "f64" || (discKind === "i32" && !lane))) return { disc, tests };
  const carrier = lane ? carrierOperand(disc, stmt.expression, host) : null;
  if (carrier !== null) {
    const table = tests ? switchTableRange(tests) : undefined;
    if (tests && table) return { disc: carrierTableKey(carrier, table.miss, builder), tests };
    return byIndex(carrierDispatch(carrier, stmt, host));
  }
  if (caseTests.kind === "string")
    // Selector mirror (`switch-disc-not-string`): a named Unsupported reason demotes cleanly under IR-first (#2138).
    throw new IrUnsupportedError(
      "operand-coercion-unsupported",
      "build",
      `ir/from-ast: string-tested switch disc lowered to ${discType.kind}, not string, in ${host.funcName}`,
    );
  return demoteToLegacy("body-shape-rejected", `ir/from-ast: switch disc must lower to i32/f64 in ${host.funcName}`);
}

/** Saturation is total, and the round trip rejects fractions, NaN and overflow without coercion. */
function exactTableKey(number: IrValueId, miss: number, builder: IrFunctionBuilder): IrValueId {
  const key = builder.emitUnary("i32.trunc_sat_f64_s", number, I32);
  const expanded = builder.emitUnary("f64.convert_i32_s", key, F64);
  const exact = builder.emitBinary("f64.eq", number, expanded, irBool());
  return builder.emitSelect(exact, key, builder.emitConst({ kind: "i32", value: miss }, I32), I32);
}

function carrierTableKey(carrier: IrValueId, miss: number, builder: IrFunctionBuilder): IrValueId {
  const value = builder.emitCoerceToExternref(carrier);
  return builder.emitIfElseValue(
    builder.emitIntrinsic("js.value.is_number", [value]),
    () => exactTableKey(builder.emitIntrinsic("js.number.unbox", [value]), miss, builder),
    () => builder.emitConst({ kind: "i32", value: miss }, I32),
    I32,
  );
}

/**
 * #2952 slice 6b — the clause index of a string-tested switch, emitted into the CURRENT buffer (nested buffers cannot
 * reference its SSA values):
 *
 * ```
 *   match := -1
 *   if (string.eq(disc, lit[n-1])) match := n-1     ;; REVERSE source order
 *   …
 *   if (string.eq(disc, lit[0]))   match := 0
 * ```
 *
 * Flat comparisons with the first clause in source order writing LAST are observationally identical to a short
 * circuit: both operands are strings, so `string.eq` is total, pure and cannot throw, and the first clause still wins
 * on duplicate literals. A short circuit would need a string-typed slot, whose ValType depends on the mode.
 */
function stringDispatch(disc: IrValueId, stmt: ts.SwitchStatement, builder: IrFunctionBuilder): IrValueId {
  const matchSlot = builder.declareSlot("__switch_str_match", { kind: "i32" });
  builder.emitSlotWrite(matchSlot, builder.emitConst({ kind: "i32", value: -1 }, I32));
  const clauses = stmt.caseBlock.clauses;
  for (let k = clauses.length - 1; k >= 0; k--) {
    const clause = clauses[k]!;
    if (!ts.isCaseClause(clause)) continue;
    const matched = builder.emitStringEq(disc, builder.emitStringConst(stringCaseTestValue(clause.expression)!), false);
    const then = builder.collectBodyInstrs(() => {
      builder.emitSlotWrite(matchSlot, builder.emitConst({ kind: "i32", value: k }, I32));
    });
    builder.emitIfStmt({ cond: matched, then, else: [] });
  }
  return builder.emitSlotRead(matchSlot);
}

/**
 * (#7354 L0b) The clause index of a switch over the carrier (§14.12.9): the tests are evaluated lazily in source order
 * and compared by strict equality, the first match ends the search, and `default` is not a test. The discriminant is
 * kept in a carrier slot, because each later test is lowered inside the previous test's `else` buffer.
 */
function carrierDispatch(disc: IrValueId, stmt: ts.SwitchStatement, host: FunctionObjectLoweringHost): IrValueId {
  const { builder } = host;
  const discSlot = builder.declareSlot("__switch_carrier", { kind: "externref" });
  const matchSlot = builder.declareSlot("__switch_match", { kind: "i32" });
  builder.emitSlotWrite(discSlot, disc);
  builder.emitSlotWrite(matchSlot, builder.emitConst({ kind: "i32", value: -1 }, I32));
  const clauses = stmt.caseBlock.clauses;
  const test = (from: number): void => {
    const k = clauses.findIndex((clause, index) => index >= from && ts.isCaseClause(clause));
    if (k < 0) return;
    const clause = clauses[k] as ts.CaseClause;
    const value = carrierOperand(host.lowerExpression(clause.expression), clause.expression, host);
    if (value === null)
      throw new IrUnsupportedError(
        "operand-coercion-unsupported",
        "build",
        `ir/from-ast: switch case test has no carrier value in ${host.funcName}`,
      );
    const matched = builder.emitDynEq(builder.emitSlotReadAs(discSlot, irDynamic()), value, {
      loose: false,
      negate: false,
    });
    const then = builder.collectBodyInstrs(() => {
      builder.emitSlotWrite(matchSlot, builder.emitConst({ kind: "i32", value: k }, I32));
    });
    builder.emitIfStmt({ cond: matched, then, else: builder.collectBodyInstrs(() => test(k + 1)) });
  };
  test(0);
  return builder.emitSlotRead(matchSlot);
}
