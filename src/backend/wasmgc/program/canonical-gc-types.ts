// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8405) The rule is the same for every backend. The path stays: it is an entry of the backend-wasmgc layer, which
// `check-compiler-boundaries` does not let go.
export { canonicalTypes, subtypesOf } from "../../../wasm/physical/canonical-types.js";
