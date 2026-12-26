// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9722) The Test262 host's private entry that gives a function the [[IsHTMLDDA]] internal slot (§B.3.6), a name no
 * program binds, and answers the function: `$262.IsHTMLDDA` holds one. ToBoolean of it is false, `typeof` answers
 * "undefined" and `==` takes it for `undefined`; everything else, `===` and `??` included, sees a function. A program
 * has one such object.
 */
export const EMULATES_UNDEFINED_ENTRY = "__js2wasm_emulates_undefined";
