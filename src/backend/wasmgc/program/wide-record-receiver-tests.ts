// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10866) The type tests in front of an access of an ordinary object, which the access of a member starts with.
import type { PackedCode } from "../../../wasm/physical/packed-code.js";

export interface ReceiverCalls {
  readonly isOrdinary: number | undefined;
  readonly isProxy: number | undefined;
}

/** `local.get`, the call of a test and the `if` that it decides, from the row `start` on. */
export interface ReceiverTest {
  readonly start: number;
  readonly branch: number;
  /** The code for an ordinary object, and the one for any other value but a proxy. */
  readonly arms: readonly number[];
  /** The test for proxies around this one, if there is one, and the accesses of locals that follow this one in its arm. */
  readonly around?: Pick<ReceiverTest, "start" | "branch"> & { readonly rest: readonly number[] };
}

/** The test for ordinary objects that begins at `row`. It may be in the other arm of one for proxies. */
export function ordinaryTest(
  code: PackedCode,
  tests: ReceiverCalls,
  calleeOf: (row: number) => number | undefined,
  row: number,
  end: number,
): ReceiverTest | undefined {
  const branch = row + 2;
  if (branch >= end || !code.is(row, "local.get") || !code.is(branch, "if")) return;
  const tested = calleeOf(row + 1);
  if (tested === undefined) return;
  const arms = Array.from(code.nestedIn(branch));
  if (tested === tests.isOrdinary) return { start: row, branch, arms };
  const otherwise = arms[1];
  if (tested !== tests.isProxy || otherwise === undefined) return;
  const [first, test, , ...rest] = code.rowsOf(otherwise);
  if (first === undefined || test === undefined || !code.is(first, "local.get", code.word(row, 0))) return;
  if (calleeOf(test) !== tests.isOrdinary || !rest.every((one) => code.isLocalAccess(one))) return;
  const inner = ordinaryTest(code, tests, calleeOf, first, code.end(otherwise));
  return inner && { ...inner, around: { start: row, branch, rest } };
}
