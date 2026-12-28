// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10175) The Script that the compiler adds to a program of modules that makes realms, for the code of the texts it gives
 * them (`ir/realm/realm-code-text.ts`). A name that no file system path has.
 */
export const REALM_CODE_FILE = "<realm-code>.js";

/** The function of the texts, at the end of the Script. */
export const REALM_CODE = "__js2wasm_realm_code";
