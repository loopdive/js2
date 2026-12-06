// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7699) The run-time RegExp pattern compiler in a realm: #7698's context-free builders linked here as the legacy
 * adapter (`src/codegen/regex-runtime/compiler.ts`) links them, with the realm's types and exception tag. It reserves
 * `$__RxState`, every helper from its signature, the driver (`__regex_compile_dynamic_full(pattern, flagBits)`,
 * answering a matcher of the literal table's carrier, or `null` outside the compiler) and the construction's checks
 * (`construction.ts`): the flag parse, and, where the realm's `exec` builds no `groups`, the named-group scan; the fill
 * builds each body once. No General_Category table is linked (`propertySpans: null`), so `\p{…}` answers `null`.
 * (#7739) A new matcher's source is EscapeRegExpPattern's text (`escape.ts`), as a literal's is, so `source` reads it.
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
  type RxEnv,
  type RxFnBody,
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
    /**
     * The realm's `exec` builds no `groups` or `indices`, and (#7700) `replace` leaves `$<` literal: a pattern that may
     * name a group, or a `d` flag, is refused.
     */
    readonly refusesUnbuiltMatchParts: boolean;
  },
) {
  const { words, carrier, flatten, refusesUnbuiltMatchParts } = inputs;
  const { layout } = flatten.stringPack;
  const state = tx.reserveType(key + ":state", buildRxStateType(words.typeIndex, layout.nativeStrDataTypeIdx));
  const helpers: { token: FunctionReservation; body: () => RxFnBody }[] = [];
  const fn = {} as Record<RxFnName, number>;
  // The exception tag's index exists once the layout is frozen: a body reads it when the fill builds it.
  let tag: number | undefined;
  const E: RxEnv = {
    st: state.typeIndex,
    arr: words.typeIndex,
    sdata: layout.nativeStrDataTypeIdx,
    get tag() {
      if (tag === undefined) throw new Error("native RegExp compiler: helper body built before the fill");
      return tag;
    },
    fn,
    propertySpans: null,
    define: (name, signature, body) => {
      const token = tx.reserveFunction(`${key}:${name}`, signature.name, signature);
      fn[name] = token.handle;
      helpers.push({ token, body });
    },
  };
  defineRegExpPatternCompilerHelpers(E);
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

  function fill(dependencies: { readonly exceptionTag: number; readonly throwSyntax: () => Instr[] }): void {
    tag = dependencies.exceptionTag;
    for (const { token, body } of helpers) tx.fillFunction(token, body());
    tx.fillFunction(
      driver,
      buildRegExpPatternCompilerDriverBody(E, {
        indexedWordAlternatives: true,
        flatStringTypeIdx: layout.nativeStrTypeIdx,
        regexpTypeIdx: carrier.typeIndex,
        flattenFuncIdx: flatten.flatten.handle,
        throwSyntax: dependencies.throwSyntax(),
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
    ...helpers.map(({ token }) => token),
    driver,
    flagBits,
    ...(mayNameGroup ? [mayNameGroup] : []),
    escapeSource,
  ];
  return Object.freeze({
    carrier,
    /** The flatten every string the construction reads goes through, and the string types around it. */
    flatten: flatten.flatten,
    layout,
    driver,
    flagBits,
    mayNameGroup,
    fill,
    types: Object.freeze([state]),
    functions,
  });
}

export type NativeRegExpPatternCompiler = ReturnType<typeof reserveNativeRegExpPatternCompiler>;
