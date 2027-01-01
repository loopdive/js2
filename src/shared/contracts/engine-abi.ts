// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10218) How a program and the QuickJS linked into it call each other. The program's side is
 * `src/stdlib/run-time-code/host.ts`, the engine's `scripts/quickjs/engine.c`.
 */
import { VALUE_BRIDGE_PREFIX } from "./value-bridge-abi.js";

/**
 * `(operation: f64, number: f64) -> f64`: the engine's one function. While it runs it may call {@link ENGINE_SERVES}.
 */
export const ENGINE = "js.object.engine";
/** The IR path lowers a call of this name as {@link ENGINE}. */
export const ENGINE_CALL = `${VALUE_BRIDGE_PREFIX}engine`;
/** Private numeric entry of scripts/node-lib/codecs/codecs.c. */
export const CODEC = "js.object.codec";
export const CODEC_CALL = `${VALUE_BRIDGE_PREFIX}codec`;
/** The function of the program, without parameters, that answers the engine's requests. */
export const ENGINE_SERVES = `${VALUE_BRIDGE_PREFIX}serve`;

/** The names in the engine's own module, which `scripts/quickjs/build.sh` makes. */
export const ENGINE_FILE = { export: "js2_engine", import: { module: "js2", name: "serve" } } as const;

/**
 * The library's global that runs a direct `eval` in a function:
 * `(value, this, isInFunction, isStrict, names, writable, get, set)`. The first `writable` of the variables `names` can be
 * stored into.
 */
export const RUN_IN_FUNCTION = "__js2wasm_run_in_function";
/** Its global that gets the `let`s, `const`s and classes of the program's script before that runs: `(names, writable, get, set)` as there. */
export const SCRIPT_SCOPE = "__js2wasm_script_scope";
/** Its global that answers for the realm's `eval` and constructors of functions, `(kind, texts)`. */
export const RUN_TEXTS = "__js2wasm_run_texts";
