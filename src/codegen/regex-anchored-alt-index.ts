// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Indexed representation for runtime-built, no-flags
 * `^(?:literal|literal|...)$` programs.
 *
 * The dynamic compiler stores the literal source body plus one
 * `(start,length,FNV)` record per alternative. The search helper hashes the
 * subject once, then uses length/hash as a rejection filter before an
 * authoritative UTF-16 comparison. Hash collisions therefore cannot change
 * RegExp semantics.
 */
import type { Instr } from "../ir/types.js";
import type { NeutralFunction } from "../wasm/model/neutral-instructions.js";
import { readEnv } from "../env.js";
import {
  writeIndexedLiteralAlternatives,
  buildIndexedAnchoredLiteralAltSearch as indexedSearch,
} from "../runtime/wasmgc/values/regexp-indexed-alternatives.js";
import { neutralToGc } from "../wasm/physical/neutral-to-gc.js";

export { REGEX_ANCHORED_LITERAL_ALT_HASH_MARKER } from "../runtime/contracts/regexp-bytecode.js";
export { REGEX_ALT_HASH_OFFSET, REGEX_ALT_HASH_PRIME } from "../runtime/wasmgc/values/regexp-indexed-alternatives.js";

function enabled(): boolean {
  return readEnv("JS2WASM_REGEX_ANCHORED_ALT_HASH") !== "0";
}

/**
 * Emit the construction-time replacement for the legacy raw alternation
 * payload. Local indices intentionally mirror
 * `ensureDynamicStandaloneRegExpCompiler`; keeping this large emission block
 * isolated prevents that already-large orchestration function from regrowing.
 */
export function buildIndexedAnchoredLiteralAltProgram(arrayTypeIdx: number, stringDataTypeIdx: number): Instr[] {
  if (!enabled()) return [];

  const FBITS = 10;
  const I = 11;
  const CH = 12;
  const SIMPLE = 13;
  const ANCHORED = 14;
  const START = 15;
  const END = 16;
  const PIPES = 17;
  const CHARS = 18;
  const NINSTR = 19;
  const PROG = 21;
  const PC = 22;
  const J = 23;
  const K = 24;
  const ALTN = 29;
  const PLAIN = 30;
  const PDATA = 3;
  const POFF = 4;

  return [
    // Replace the raw pipe-delimited payload with an indexed sibling. The
    // source body stays intact for authoritative equality; metadata is built
    // once when the runtime RegExp is constructed.
    { op: "local.get", index: SIMPLE },
    { op: "local.get", index: ANCHORED },
    { op: "i32.and" },
    { op: "local.get", index: FBITS },
    { op: "i32.eqz" },
    { op: "i32.and" },
    { op: "local.get", index: PLAIN },
    { op: "i32.and" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: neutralToGc(
        writeIndexedLiteralAlternatives(arrayTypeIdx, stringDataTypeIdx, {
          cursor: I,
          unit: CH,
          start: START,
          end: END,
          separators: PIPES,
          length: CHARS,
          count: NINSTR,
          program: PROG,
          record: PC,
          wordStart: J,
          ordinal: K,
          hash: ALTN,
          data: PDATA,
          offset: POFF,
        }),
      ),
    },
  ];
}

export function buildIndexedAnchoredLiteralAltSearch(arrayTypeIdx: number, stringDataTypeIdx: number): NeutralFunction {
  return enabled() ? indexedSearch(arrayTypeIdx, stringDataTypeIdx) : { body: [], locals: [] };
}
