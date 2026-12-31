// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#743) `.d.ts` entrypoint seeding — front-end seed collection.
//
// Problem: a `.js`/`.mjs` package entry's EXPORTED functions have no internal
// call sites (they are called from outside the module), so neither the IR
// fixpoint (`src/ir/propagate.ts`) nor the legacy call-site scan
// (`src/codegen/declarations/param-return-inference.ts`) ever gets a seed for
// their parameters — every inference chain starting at an entrypoint bottoms
// out at `dynamic`. But packages that SHIP declarations (acorn:
// `dist/acorn.d.ts` says `parse(input: string, options: Options)`) state
// exactly what those parameters are.
//
// This module turns a shipped sibling `.d.ts` into a per-export, per-parameter
// SEED map that both inference lanes consult from the SAME object, so the two
// lanes cannot see different seeds (the "function typeIdx parity mismatch"
// hazard). Seeds are claims, not proofs:
//
//  - SEED, do not force — the IR fixpoint starts a seeded parameter at the
//    declared atom and still JOINS every internal call site's evidence on top,
//    so a conflicting internal caller widens per the lattice (evidence beats
//    the claim). The legacy lane consults the seed only in its
//    `sawCallSite === false` arm (#3471's exported-entrypoint case) — any
//    internal call site wins outright.
//  - TRUST BOUNDARY — a `.d.ts` is a claim an external caller can violate.
//    Seeded parameters therefore only narrow to types whose entry path is
//    already guarded by the WebAssembly boundary itself: `number` → an `f64`
//    param (the JS API applies ToNumber; a violating argument becomes NaN,
//    never a reinterpreted bit pattern) and `string` → the native-string ref
//    param (a violating argument fails the JS API's typed-reference conversion
//    with a TypeError before the body runs; in externref-string lanes the seed
//    is a no-op at the ABI). No other declared type is seeded in this slice —
//    interface/object types (`options: Options`) intentionally collect as
//    `null` (unseedable) so the report can name them.
//
// Everything is gated on `JS2WASM_DTS_ENTRYPOINT_SEEDS` (**ON by default since
// 2026-08-08**; `=0` disables): with the flag off, `resolveDtsEntryDeclarations`
// returns undefined, no extra Program root is added, no seed map exists, and
// compilation is byte-identical to the pre-flip compiler.

/** Synthetic Program root name for the entry's sibling declaration file. */
export const DTS_ENTRY_DECLS_NAME = "__entry_declarations__.d.ts";

/**
 * Seedable declared-parameter atoms. Deliberately only the two types whose
 * export boundary already carries a coercion/trap guard (see module doc).
 */
export type DtsSeedAtom = "f64" | "string";

/**
 * Per LOCAL top-level function name (the name both inference lanes key on),
 * the declared per-parameter seed — `null` marks an unseedable position
 * (no annotation, optional/rest, or a type outside the guarded set).
 */
export type DtsEntrypointSeeds = ReadonlyMap<string, readonly (DtsSeedAtom | null)[]>;
