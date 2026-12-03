// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7699) The run-time RegExp pattern compiler in a realm: #7698's context-free builders linked here as the legacy
 * adapter (`src/codegen/regex-runtime/compiler.ts`) links them, with the realm's types and exception tag. It reserves
 * `$__RxState`, the helpers in `RX_FN_NAMES` order, the driver (`__regex_compile_dynamic_full(pattern, flagBits)`,
 * answering a matcher of the literal table's carrier, or `null` outside the compiler) and the construction's checks
 * (`construction.ts`): the flag parse, and, where the realm's `exec` builds no `groups`, the named-group scan. No
 * General_Category table is linked (`propertySpans: null`), so `\p{…}` answers `null`. (#7739) A new matcher's source
 * is EscapeRegExpPattern's text (`escape.ts`), as a literal's is, so `source` reads it.
 */
import {
  buildRegExpPatternCompilerDriverBody,
  defineRegExpPatternCompilerHelpers,
} from "../../../runtime/wasmgc/values/regexp-pattern-compiler/driver.js";
import {
  buildRegExpFlagParseBody,
  buildRegExpMayNameGroupBody,
} from "../../../runtime/wasmgc/values/regexp-pattern-compiler/construction.js";
import { buildRegExpEscapeSourceBody } from "../../../runtime/wasmgc/values/regexp-pattern-compiler/escape.js";
import {
  buildRxStateType,
  RX_FN_NAMES,
  type RxEnv,
  type RxFnDefinition,
  type RxFnName,
} from "../../../runtime/wasmgc/values/regexp-pattern-compiler/env.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import type {
  FunctionReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import type { NativeStringFlattenReservations } from "./native-string-flatten.js";

export function reserveNativeRegExpPatternCompiler(
  tx: PhysicalModuleReservations,
  key: string,
  inputs: {
    readonly words: TypeReservation;
    readonly carrier: TypeReservation;
    readonly flatten: NativeStringFlattenReservations;
    /** The realm's `exec` builds no `groups` or `indices`: a pattern that may name a group is refused. */
    readonly refusesUnbuiltMatchParts: boolean;
  },
) {
  const { words, carrier, flatten, refusesUnbuiltMatchParts } = inputs;
  const { layout } = flatten.stringPack;
  const state = tx.reserveType(key + ":state", buildRxStateType(words.typeIndex, layout.nativeStrDataTypeIdx));
  const env = (tag: number, fn: Record<RxFnName, number>, define: RxEnv["define"]): RxEnv => ({
    st: state.typeIndex,
    arr: words.typeIndex,
    sdata: layout.nativeStrDataTypeIdx,
    tag,
    fn,
    propertySpans: null,
    define,
  });
  // A helper's signature is known only once its body is built, which needs every helper's handle: build them once
  // against placeholder handles for the signatures, reserve, then build again into the reservations.
  const definitions = new Map<RxFnName, RxFnDefinition>();
  const placeholders = Object.fromEntries(RX_FN_NAMES.map((name) => [name, 0])) as Record<RxFnName, number>;
  defineRegExpPatternCompilerHelpers(env(0, placeholders, (name, definition) => definitions.set(name, definition)));
  const helpers = new Map(
    RX_FN_NAMES.map((name) => {
      const { name: symbol, params, results } = definitions.get(name)!;
      return [name, tx.reserveFunction(`${key}:${name}`, symbol, { params, results })] as const;
    }),
  );
  const flat = { kind: "ref", typeIdx: layout.nativeStrTypeIdx } as const;
  const check = (name: string, symbol: string) =>
    tx.reserveFunction(`${key}:${name}`, symbol, { params: [flat], results: [{ kind: "i32" }] });
  const driver = tx.reserveFunction(key + ":driver", "__regex_compile_dynamic_full", {
    params: [{ kind: "ref", typeIdx: layout.anyStrTypeIdx }, { kind: "i32" }],
    results: [{ kind: "ref_null", typeIdx: carrier.typeIndex }],
  });
  const flagBits = check("flag-bits", "__regexp_flag_bits");
  const mayNameGroup = refusesUnbuiltMatchParts ? check("may-name-group", "__regexp_may_name_group") : undefined;
  const matcher = { kind: "ref", typeIdx: carrier.typeIndex } as const;
  const escapeSource = tx.reserveFunction(key + ":escape-source", "__regexp_escape_source", {
    params: [matcher],
    results: [matcher],
  });

  function fill(dependencies: { readonly exceptionTag: number; readonly throwSyntax: readonly Instr[] }): void {
    const handles = Object.fromEntries([...helpers].map(([name, token]) => [name, token.handle]));
    const E = env(dependencies.exceptionTag, handles as Record<RxFnName, number>, (name, definition) =>
      tx.fillFunction(helpers.get(name)!, { locals: definition.locals, body: definition.body }),
    );
    defineRegExpPatternCompilerHelpers(E);
    tx.fillFunction(
      driver,
      buildRegExpPatternCompilerDriverBody(E, {
        flatStringTypeIdx: layout.nativeStrTypeIdx,
        regexpTypeIdx: carrier.typeIndex,
        flattenFuncIdx: flatten.flatten.handle,
        throwSyntax: [...dependencies.throwSyntax],
        afterCreate: [{ op: "call", funcIdx: escapeSource.handle }],
      }),
    );
    const types = { flatStringTypeIdx: layout.nativeStrTypeIdx, stringDataTypeIdx: layout.nativeStrDataTypeIdx };
    tx.fillFunction(
      escapeSource,
      buildRegExpEscapeSourceBody({
        ...types,
        regexpTypeIdx: carrier.typeIndex,
        flattenFuncIdx: flatten.flatten.handle,
      }),
    );
    tx.fillFunction(flagBits, buildRegExpFlagParseBody(types));
    if (mayNameGroup) tx.fillFunction(mayNameGroup, buildRegExpMayNameGroupBody(types));
  }
  const functions: readonly FunctionReservation[] = [
    ...helpers.values(),
    driver,
    flagBits,
    ...(mayNameGroup ? [mayNameGroup] : []),
    escapeSource,
  ];
  return Object.freeze({ carrier, driver, flagBits, mayNameGroup, fill, types: Object.freeze([state]), functions });
}

export type NativeRegExpPatternCompiler = ReturnType<typeof reserveNativeRegExpPatternCompiler>;
