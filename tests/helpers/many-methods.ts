// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** Only the instances of so large a prototype get a layout, and only named calls tell its size. */
const NUMBERS = Array.from({ length: 128 }, (_, i) => i);

/** 128 methods of the prototype `pp`. */
export const MANY_METHODS = NUMBERS.map((i) => `pp.many${i} = function () { return this.pos + ${i} };`).join(" ");
/** Calls all of them on `r` and hands the results to `put`. */
export const MANY_CALLS = `put([${NUMBERS.map((i) => `r.many${i}()`).join(", ")}]);`;
