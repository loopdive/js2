// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

// Compatibility names share the complete runtime-aware verifier implementation.
export { irGlobalReferenceProblem, irTypeReferenceProblem, verifyIrFunction } from "./runtime/verify.js";
export type { IrVerifyError, IrVerificationOptions } from "./runtime/verify.js";
