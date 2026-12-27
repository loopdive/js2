// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9315) Endo's package, whose place the IR path takes itself: the resolver leaves its imports alone. */
export const SES_PACKAGE = "ses";
/** The modules of it that js2 has. */
export const SES_MODULES: readonly string[] = [SES_PACKAGE, `${SES_PACKAGE}/lockdown`];
