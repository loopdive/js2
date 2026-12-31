// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#2952 slice 6b, #7354 L0b) The discriminant a lowered `switch` dispatches on. The clause ladder (`emitSwitch`)
 * selects by an i32/f64 compared against compile-time tests; a switch it cannot compare directly first computes the
 * matching clause's INDEX (or -1), and the ladder's tests become the clause indexes. The -1 sentinel is out of the
 * `[0, n)` range, so it falls to the ladder's no-match target: the `default` clause when present, past the ladder
 * otherwise. Deliberately no new IR node: the ladder, its `br_table` fast path, fallthrough and `break` stay as slice 4
 * shipped them.
 */
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { keepDynamic } from "../classes/sealed-locals.js";
import { sameReference } from "../classes/sealed-values.js";
import { asVal, irDynamic, irVal, type IrType, type IrValueId } from "../nodes.js";
import { demoteToLegacy, IrUnsupportedError } from "../outcomes.js";
import {
  carrierOperand,
  onPreparedDynamicLane,
  type FunctionObjectLoweringHost,
} from "../functions/function-object-lowering.js";
import { unmatchedI32 } from "../core/switch-table.js";
import { numericCaseTestValue, stringCaseTestValue, switchCaseTests } from "./switch-case-tests.js";

const I32 = irVal({ kind: "i32" });

/** The value the ladder dispatches on, and whether its tests are clause indexes rather than the literals. */
export interface SwitchDiscriminant {
  readonly disc: IrValueId;
  readonly byIndex: boolean;
}

/** The case tests of a lowered `switch`, and the hint they imply for its discriminant. */
export interface SwitchTests {
  readonly kind: ReturnType<typeof switchCaseTests>["kind"];
  readonly hint: IrType;
}

/** (#7354 L0b) The Prepared lane, which has no selector, takes tests of any kind. */
export function switchTests(stmt: ts.SwitchStatement, host: FunctionObjectLoweringHost): SwitchTests {
  const tests = switchCaseTests(stmt);
  if (tests.kind === "rejected" && (!onPreparedDynamicLane(host) || tests.reason === "switch-multiple-defaults"))
    throw new IrUnsupportedError("body-shape-rejected", "build", `ir/from-ast: ${tests.reason} in ${host.funcName}`);
  if (tests.kind === "string") return { kind: tests.kind, hint: { kind: "string" } };
  return { kind: tests.kind, hint: tests.kind === "numeric" ? irVal({ kind: "f64" }) : irDynamic() };
}

/**
 * What the ladder dispatches on for the discriminant's value `disc` (§14.12.9 step 1). Numeric literal tests compare an
 * i32/f64 discriminant directly; string literal tests compare a string one by `string.eq`. (#7354 L0b) On the Prepared
 * lane any other discriminant, and mixed or non-literal tests, take the carrier dispatch. So does an `i32` discriminant
 * there: it may be a Boolean, which strict equality never equates with a number (`switch (true) { case 1: }`).
 * `caseBlock` lowers the tests, which read the block's own bindings; the discriminant reads those of `host`.
 */
export function switchDiscriminant(
  stmt: ts.SwitchStatement,
  { kind }: SwitchTests,
  disc: IrValueId,
  host: FunctionObjectLoweringHost,
  caseBlock: FunctionObjectLoweringHost,
): SwitchDiscriminant {
  const lane = onPreparedDynamicLane(host);
  const discType = host.builder.typeOf(disc);
  const discKind = asVal(discType)?.kind ?? discType.kind;
  if (kind === "string" && discKind === "string")
    return { disc: stringDispatch(disc, stmt, host.builder), byIndex: true };
  const miss = lane && kind === "numeric" ? unmatchedI32(numericTests(stmt)) : null;
  if (kind === "numeric" && discKind === "f64") {
    const keyed = miss !== null && stmt.caseBlock.clauses.length >= WORTH_A_KEY;
    return { disc: keyed ? exactKey(disc, miss, host.builder) : disc, byIndex: false };
  }
  if (kind === "numeric" && discKind === "i32" && !lane) return { disc, byIndex: false };
  const carrier = lane ? carrierOperand(disc, stmt.expression, host) : null;
  if (carrier !== null && miss !== null)
    return { disc: numericCarrierKey(carrier, miss, host.builder), byIndex: false };
  if (carrier !== null) return { disc: carrierDispatch(carrier, stmt, caseBlock), byIndex: true };
  if (kind === "string")
    // Selector mirror (`switch-disc-not-string`): a named Unsupported reason demotes cleanly under IR-first (#2138).
    throw new IrUnsupportedError(
      "operand-coercion-unsupported",
      "build",
      `ir/from-ast: string-tested switch disc lowered to ${discType.kind}, not string, in ${host.funcName}`,
    );
  return demoteToLegacy("body-shape-rejected", `ir/from-ast: switch disc must lower to i32/f64 in ${host.funcName}`);
}

const numericTests = (stmt: ts.SwitchStatement): (number | null)[] =>
  stmt.caseBlock.clauses.map((clause) => (ts.isCaseClause(clause) ? numericCaseTestValue(clause.expression) : null));

/** With fewer clauses, the conversion of an f64 to an i32 costs about as much as the comparisons it saves (estimated). */
const WORTH_A_KEY = 5;

/** `value` as an i32, or `miss`. The round trip admits both zeros and rejects NaN, fractions, and saturation. */
function exactKey(value: IrValueId, miss: number, builder: IrFunctionBuilder): IrValueId {
  const key = builder.emitUnary("i32.trunc_sat_f64_s", value, I32);
  const roundTrip = builder.emitUnary("f64.convert_i32_s", key, irVal({ kind: "f64" }));
  const exact = builder.emitBinary("f64.eq", value, roundTrip, I32);
  return builder.emitSelect(exact, key, builder.emitConst({ kind: "i32", value: miss }, I32), I32);
}

// Strict equality against numeric literals never converts an object or a string.
function numericCarrierKey(carrier: IrValueId, miss: number, builder: IrFunctionBuilder): IrValueId {
  const carrierSlot = builder.declareSlot("__switch_number_value", { kind: "externref" });
  const keySlot = builder.declareSlot("__switch_number_key", { kind: "i32" });
  builder.emitSlotWrite(carrierSlot, carrier);
  builder.emitSlotWrite(keySlot, builder.emitConst({ kind: "i32", value: miss }, I32));
  const isNumber = builder.emitIntrinsic("js.value.is_number", [builder.emitSlotRead(carrierSlot)]);
  const then = builder.collectBodyInstrs(() => {
    const value = builder.emitIntrinsic("js.number.unbox", [builder.emitSlotRead(carrierSlot)]);
    builder.emitSlotWrite(keySlot, exactKey(value, miss, builder));
  });
  builder.emitIfStmt({ cond: isNumber, then, else: [] });
  return builder.emitSlotRead(keySlot);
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
 * kept in a slot, because each later test is lowered inside the previous test's `else` buffer. (#9698) Two references to
 * instances are compared as such.
 */
function carrierDispatch(disc: IrValueId, stmt: ts.SwitchStatement, host: FunctionObjectLoweringHost): IrValueId {
  const { builder } = host;
  const kept = keepDynamic(builder, "__switch_carrier", disc);
  const matchSlot = builder.declareSlot("__switch_match", { kind: "i32" });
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
    const tested = kept();
    const matched =
      sameReference(builder, tested, value, false) ?? builder.emitDynEq(tested, value, { loose: false, negate: false });
    const then = builder.collectBodyInstrs(() => {
      builder.emitSlotWrite(matchSlot, builder.emitConst({ kind: "i32", value: k }, I32));
    });
    builder.emitIfStmt({ cond: matched, then, else: builder.collectBodyInstrs(() => test(k + 1)) });
  };
  test(0);
  return builder.emitSlotRead(matchSlot);
}
