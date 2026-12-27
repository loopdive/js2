// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

// All that js2 still takes from the `typescript` package when it runs (#9863): the checker, and the emitter of a
// benchmark. The syntax comes from js2's own copy, so a host passed to these functions hands out trees of that copy;
// both have the same version, so they number kinds and flags alike.
import { ofPackage } from "./frontend/typescript-package.js";

export const createProgram = ofPackage("createProgram");
export const transpileModule = ofPackage("transpileModule");
