// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
const lazyInternalUtilInspect = () => ({ inspect: fs.inspect });
const HideStackFramesError = Error;
function E(code, format, Type) {
  return function (...args) {
    // Node's formatters also define non-enumerable metadata on the error.
    const error = new Type("");
    let i = 0;
    error.message = typeof format === "function" ? format.apply(error, args) : format.replace(/%s/g, () => args[i++]);
    error.code = code;
    return error;
  };
}
