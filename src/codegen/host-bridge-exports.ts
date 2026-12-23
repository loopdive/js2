// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// host-bridge-exports.ts — the #4035 export-policy sink.
//
// The host bridge is the surface a JAVASCRIPT host uses to reach inside WasmGC
// values it cannot otherwise read: `__vec_*` to materialize arrays,
// `__sget_*`/`__sset_*` to read compiled-struct fields (a plain `obj[field]` on
// a WasmGC struct yields `undefined`), `__call_fn*` to invoke closures,
// `__exn_render_*` to render a natively-thrown payload, `__stdout_*` to drain
// the host-free print sink. In js-host mode that is the CALLING CONVENTION and
// `src/runtime.ts` depends on it. In standalone/WASI there is no JS host: the
// module runs under wasmtime, needs its own exports plus `_start`, and the
// bridge's only consumers are harness-side (#2962, #3469).
//
// (#5384) The `__exn_render_*` pair is the exception to that framing: it needs
// no host import at all, so in standalone/WASI it is the ONLY way any host —
// JS, wasmtime or another Wasm module — can read a payload it caught through
// `__exn_tag`. It is kept for a module whose source throws; see
// `stripHostBridgeExports`. (#8059) The `__stdout_*` readout is kept for the
// same reason when the source prints.
//
// Because exports are GC roots, wasm-opt can strip none of what they pin — a
// standalone module that used one array and threw once shipped ~21 kB of
// float-formatting tables it never called (#4034 measured the cascade).
//
// **Why strip at the sink instead of gating each emitter.** Every producer
// stays unconditional, so there is exactly one decision point and no new
// "emitted but half-wired" states to reason about. Removing the export entry
// is enough: the following `eliminateDeadImports` pass plus `-O3` reclaim the
// functions, types and globals it was holding live. Gating ~15 emitters would
// spread the policy across the codegen and risk a partially-built bridge.

import type { WasmModule } from "../ir/types.js";
import {
  finalizeCtorClosureHostBridgeExports,
  isCompilerOwnedCtorClosureHostBridgeExport,
  isCoreCtorClosureHostBridgePublicName,
} from "./closure-exports.js";
import type { CodegenContext } from "./context/types.js";
import {
  finalizeDateHostBridgeExports,
  isCompilerOwnedDateHostBridgeExport,
  isCoreDateHostBridgePublicName,
} from "./date-host-bridge.js";
import { isCompilerOwnedVecHostBridgeExport, isCoreVecHostBridgePublicName } from "./vec-access-exports.js";

/**
 * Export-name prefixes owned by the bridge. Short aliases (`$v0`, `$c0`, `$d0`,
 * `$cm`/`$ct`/`$cu`, `$dm`/`$dt`/`$du`) are the size-optimized twins
 * `src/runtime.ts` falls back to and are matched exactly, not by prefix, so a
 * user function called `$very_important` is never caught.
 */
const BRIDGE_PREFIXES: readonly string[] = [
  "__vec_",
  "__sget_",
  "__sset_",
  "__call_fn",
  "__closure_",
  "__is_vec",
  "__is_closure",
  "__is_data_struct",
  "__struct_field_names",
  "__exn_render_",
  "__stdout_",
  "__new_vec_",
  "__dv_byte_",
];

/** Exact alias names (see `_VEC_HOST_BRIDGE_EXPORTS` &c. in src/runtime.ts). */
const BRIDGE_ALIASES: ReadonlySet<string> = new Set([
  ...["$v0", "$v1", "$v2", "$v3", "$v4", "$v5"],
  ...[
    "$c0",
    "$c1",
    "$c2",
    "$c3",
    "$c4",
    "$c5",
    "$c6",
    "$c7",
    "$c8",
    "$c9",
    "$ca",
    "$cb",
    "$cc",
    "$cd",
    "$ce",
    "$cf",
    "$cg",
  ],
  ...["$cm", "$ct", "$cu"],
  ...["$d0", "$d1", "$dm", "$dt", "$du"],
]);

/**
 * The manifest/marker exports carry a NUL in the name
 * (`__\0js2_closure_host_bridge`), so match on the stable infix.
 */
const BRIDGE_INFIX = "js2_";

export function isHostBridgeExportName(name: string): boolean {
  if (BRIDGE_ALIASES.has(name)) return true;
  if (name.includes(BRIDGE_INFIX) && name.includes("host_bridge")) return true;
  return BRIDGE_PREFIXES.some((p) => name.startsWith(p));
}

/**
 * Drop the bridge export entries when policy says this module does not publish
 * them. MUST run before `eliminateDeadImports` so the freed functions/types are
 * actually reclaimed rather than merely unreachable.
 *
 * Deliberately NOT stripped, because they are not JS-inspection surface:
 * `memory`, `_start` (the WASI entry point), `__exn_tag` (the exception tag a
 * pure-Wasm host still needs to catch), and every user export.
 *
 * (#5384) `__exn_render_prepare` / `__exn_render_char` are the COMPANION of
 * `__exn_tag` for a module that throws, not value interop: #2962 built them
 * precisely so a payload renders with ZERO host imports, which makes them as
 * reachable from wasmtime as from a JS host. Catching the tag without them
 * yields a GC ref no host of any kind can read — every host-free standalone
 * throw rendered as `"uncaught Wasm-GC exception (non-stringifiable payload)"`,
 * and #5383's standalone Temporal provider could not be diagnosed at all.
 * (#6666) They are always kept; the EMITTER picks the flavor — the full
 * `__any_to_string` renderer iff the source has a `throw` statement
 * (`ctx.usesSourceThrowStatement`), else the lite `$Error_struct`/string
 * renderer (`exn-render-lite.ts`). Publishing the full one on `ctx.exnTagIdx >= 0` instead
 * would republish them for every module, because the export-boundary bridge
 * arms the tag before any user code is read — see the field doc in
 * `context/types.ts` for the 6,076 → 49,032 B measurement that rules that out.
 */
export function stripHostBridgeExports(ctx: CodegenContext): number {
  // The internal policy sink runs before index-space freeze. Validate the
  // recorded Date and constructor descriptors before either policy outcome;
  // post-generation copies have no context-bound provenance and remain
  // noncompiler entries.
  if (!ctx.indexSpaceFrozen) {
    finalizeCtorClosureHostBridgeExports(ctx);
    finalizeDateHostBridgeExports(ctx);
  }
  if (ctx.emitHostBridge) return 0;
  const mod: WasmModule = ctx.mod;
  const before = mod.exports.length;
  mod.exports = mod.exports.filter((ex) => {
    // Authenticate the recorded, context-bound object identity before every
    // shared public namespace. A recorded Date descriptor remains authoritative
    // if a post-freeze mutation renames it into the vec or constructor family;
    // copies and donors never authenticate.
    if (isCompilerOwnedDateHostBridgeExport(ctx, ex)) return false;
    if (isCompilerOwnedCtorClosureHostBridgeExport(ctx, ex)) return false;
    if (isCompilerOwnedVecHostBridgeExport(ctx, ex)) return false;
    // The three Date names are a shared public namespace. Only the exact
    // recorded descriptor identity authorizes removal; a user descriptor with
    // an exact spelling or a coincident numeric target survives.
    if (isCoreDateHostBridgePublicName(ex.name)) return true;
    // Core vec names are a shared public namespace: only exact compiler
    // provenance authorizes removal. A user export with a matching spelling
    // must survive standalone/WASI stripping.
    if (isCoreVecHostBridgePublicName(ex.name)) return true;
    // Constructor-closure names are a separate shared namespace: only the
    // recorded bit-17 descriptor authorizes removal. An exact allocator join
    // is rejected by pre-freeze finalization, not used for removal
    // authorization; a same-spelled user export survives standalone/WASI.
    if (isCoreCtorClosureHostBridgePublicName(ex.name)) return true;
    // (#5384) The host-free exception readout survives for a module that has a
    // source `throw` — see the doc above. Deliberately checked here rather than
    // by removing the prefix, so `isHostBridgeExportName` keeps naming the full
    // family for every other caller.
    // (#6666) A module WITHOUT a source throw keeps it too: the emitter then
    // publishes the lite body (compiler-synthesized `$Error_struct` / string
    // payloads only, no number formatter), so the #4034 floor is unaffected.
    if (ex.name.startsWith("__exn_render_")) return true;
    // (#8059) Same argument for the stdout readout: the sink exists only when
    // the source prints, and `__stdout_prepare`/`__stdout_char` are the only way
    // an embedder (the playground's browser embedder, wasmtime) sees that output.
    if (ex.name.startsWith("__stdout_")) return true;
    return !isHostBridgeExportName(ex.name);
  });
  return before - mod.exports.length;
}
