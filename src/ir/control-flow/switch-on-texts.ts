// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10789) The clause of a `switch` whose tests are all texts. The length of the value, then one of its characters,
 * select the texts that it can still be, mostly a single one, and only these are compared, if at all. The tests are literals and
 * the value is a string by then, so nobody sees which of them run.
 */
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { irVal, type IrValueId } from "../nodes.js";
import { stringCaseTestValue } from "./switch-case-tests.js";
import { clauseMatch, type ClauseMatch } from "./switch-clause-match.js";

const I32 = irVal({ kind: "i32" });
const F64 = irVal({ kind: "f64" });

/** The clause index for `value`, a string or a dynamic value: one that holds no string is none of the texts either. */
export function dispatchText(value: IrValueId, stmt: ts.SwitchStatement, builder: IrFunctionBuilder): IrValueId {
  const match = clauseMatch(builder);
  if (builder.typeOf(value).kind === "string") matchText(value, stmt, builder, match);
  else {
    const carrier = builder.emitCoerceToExternref(value);
    const then = builder.collectBodyInstrs(() =>
      matchText(builder.emitIntrinsic("js.value.as_string", [carrier]), stmt, builder, match),
    );
    builder.emitIfStmt({ cond: builder.emitIntrinsic("js.value.is_string", [carrier]), then, else: [] });
  }
  return match.read();
}

/** With fewer texts of one length, reading a character costs as much as the comparisons it saves (estimated). */
const WORTH_A_CHARACTER = 3;

function matchText(text: IrValueId, stmt: ts.SwitchStatement, builder: IrFunctionBuilder, match: ClauseMatch): void {
  /** The clause of each text: the first one, where several have the same. */
  const clauses = new Map<string, number>();
  for (const [k, clause] of stmt.caseBlock.clauses.entries()) {
    const test = ts.isCaseClause(clause) ? stringCaseTestValue(clause.expression) : null;
    if (test !== null && !clauses.has(test)) clauses.set(test, k);
  }
  const compare = ([test, ...others]: readonly string[]): void => {
    if (test === undefined) return;
    const equal = builder.emitStringEq(text, builder.emitStringConst(test), false);
    match.when(equal, clauses.get(test)!, () => compare(others));
  };
  const byCharacter = (tests: readonly string[]): void => {
    const at = tellingPosition(tests);
    const index = builder.emitConst({ kind: "i32", value: at }, I32);
    const unit = builder.emitCall(irIntrinsicFuncRef("js.object.string-char-code-at"), [text, index], F64)!;
    // A text whose only character is known needs no comparison.
    const rest = tests[0]!.length > 1 ? compare : ([test]: readonly string[]) => match.take(clauses.get(test!)!);
    selectBy(builder, unit, tests, (test) => test.charCodeAt(at), rest);
  };
  const ofOneLength = (tests: readonly string[]) => (tests.length < WORTH_A_CHARACTER ? compare : byCharacter)(tests);
  selectBy(builder, builder.emitStringLen(text), [...clauses.keys()], ({ length }) => length, ofOneLength);
}

/** Runs `inside` for those of `tests` whose number is `key`, a whole number. */
function selectBy(
  builder: IrFunctionBuilder,
  key: IrValueId,
  tests: readonly string[],
  numberOf: (test: string) => number,
  inside: (tests: readonly string[]) => void,
): void {
  const breakLabel = builder.freshLoopLabel();
  const numbers = [...new Set(tests.map(numberOf))];
  const bodies = numbers.map((number) =>
    builder.collectBodyInstrs(() => {
      inside(tests.filter((test) => numberOf(test) === number));
      builder.emitBrLabel(breakLabel, "break");
    }),
  );
  const disc = builder.emitUnary("i32.trunc_sat_f64_s", key, I32);
  const discSlot = builder.declareSlot("__switch_key", { kind: "i32" });
  builder.emitSwitch({ disc, discSlot, tests: numbers, bodies, breakLabel });
}

/** Where texts of one length differ most. */
function tellingPosition(tests: readonly string[]): number {
  const kinds = tests[0]!.split("").map((_, at) => new Set(tests.map((test) => test.charCodeAt(at))).size);
  return kinds.indexOf(Math.max(...kinds));
}
