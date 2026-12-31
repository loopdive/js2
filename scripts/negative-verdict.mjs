// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * The verdict of a parse, early or resolution negative that compiled (#2920): the compiler did not find the expected
 * early error. That the module may then fail to instantiate proves nothing, so this is always a fail.
 *
 * @param {string|undefined} expectedType e.g. "SyntaxError"
 * @returns {{status: "fail", error: string}}
 */
export function negativeCompileSucceededVerdict(expectedType) {
  return {
    status: "fail",
    error: `expected ${expectedType || "early error"} but compiled with no diagnostic (early error not detected)`,
  };
}
