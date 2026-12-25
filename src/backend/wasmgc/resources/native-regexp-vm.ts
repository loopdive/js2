// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { buildIndexedAnchoredLiteralAltSearch } from "../../../runtime/wasmgc/values/regexp-indexed-alternatives.js";
import {
  declareRegExpFrameArrayType,
  declareRegExpFrameType,
  NATIVE_REGEXP_WORD_ARRAY,
} from "../../../runtime/wasmgc/values/regexp-carrier-layouts.js";
import { buildRegExpSearchBody } from "../../../runtime/wasmgc/values/regexp-search-body.js";
import {
  buildRegExpClassMatchBody,
  buildRegExpRunBody,
  regExpVmSignatures,
} from "../../../runtime/wasmgc/values/regexp-vm-bodies.js";
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";

import type {
  NativeDeclaredValType,
  NativeResourceRecipe,
  NativeStringValueDeclaration,
} from "../../../runtime/wasmgc/values/native-resource-declaration-types.js";
import { literalPattern, type NativeRegExpLiteralProgram } from "../../../runtime/contracts/regexp-bytecode.js";
import { directPatternSteps } from "../../../runtime/wasmgc/values/regexp-direct/program-flow.js";
import { reserveDirectRegExpMatchers } from "./native-regexp-direct.js";
import { reserveNativeRegExpLinearSearch } from "./native-regexp-linear-search.js";
import {
  executeNativeResourceRecipe,
  freezeNativeResourceRecipe,
  requireNativeDeclaredReservation,
} from "./native-resource-declarations.js";

/** The symbolic inventory and reservation share one list of matcher resources. */
export function declareNativeRegExpVmResources(
  key: string,
  stringDataKey: string,
  borrowedWordsKey?: string,
  searchKey = key + ":search",
): NativeResourceRecipe {
  const wordKey = borrowedWordsKey ?? key + ":words";
  const frameKey = key + ":frame";
  const framesKey = key + ":frames";
  const wordsRef = { kind: "ref", typeKey: wordKey } as const;
  const framesRef = { kind: "ref_null", typeKey: framesKey } as const;
  const { classMatch, run, search } = regExpVmSignatures<NativeDeclaredValType>({
    i32Array: wordsRef,
    stringData: { kind: "ref", typeKey: stringDataKey },
  });
  const declarations: NativeStringValueDeclaration[] = [
    ...(borrowedWordsKey
      ? []
      : ([
          {
            key: wordKey,
            role: ["regexp-vm", "words"],
            space: "type",
            shape: NATIVE_REGEXP_WORD_ARRAY,
          },
        ] satisfies NativeStringValueDeclaration[])),
    { key: frameKey, role: ["regexp-vm", "frame"], space: "type", shape: declareRegExpFrameType(wordKey) },
    { key: framesKey, role: ["regexp-vm", "frames"], space: "type", shape: declareRegExpFrameArrayType(frameKey) },
    {
      key: key + ":stack",
      role: ["regexp-vm", "stack"],
      space: "global",
      name: "__re_stack_pool",
      valueType: framesRef,
      mutable: true,
    },
    {
      key: key + ":empty-captures",
      role: ["regexp-vm", "empty-captures"],
      space: "global",
      name: "__re_caps_dummy",
      valueType: wordsRef,
      mutable: false,
    },
    {
      key: key + ":class-match",
      role: ["regexp-vm", "class-match"],
      space: "function",
      name: "__regex_class_match",
      signature: classMatch,
    },
    { key: key + ":run", role: ["regexp-vm", "run"], space: "function", name: "__regex_run", signature: run },
    {
      key: searchKey,
      role: ["regexp-vm", "search"],
      space: "function",
      name: "__regex_search",
      signature: search,
    },
  ];
  return freezeNativeResourceRecipe({
    declarations,
    reservationSteps: declarations.map(({ key: resourceKey }) => ({
      phase: "resources",
      kind: "reserve",
      resourceKey,
    })),
  });
}

/** (#8640, #8988) The search calls the function of a literal by its number in this table, so its key says which. */
const regExpSearchKey = (key: string, literals: readonly NativeRegExpLiteralProgram[]) =>
  literals.some(directPatternSteps) ? `${key}:search:${JSON.stringify(literals.map(literalPattern))}` : `${key}:search`;

/**
 * Reserve the one backtracking VM for statically compiled patterns. The caller owns its language-level exception.
 * (#9140) With `linearSearch`, a search that exhausts its step budget goes on with the linear search.
 */
export function reserveNativeStaticRegExpVm(
  tx: PhysicalModuleReservations,
  key: string,
  stringData: TypeReservation,
  borrowedWords?: TypeReservation,
  literals: readonly NativeRegExpLiteralProgram[] = [],
  linearSearch = false,
) {
  tx.assertTypeReservation(stringData);
  const { object: data } = stringData;
  if (data.kind !== "array" || data.element.kind !== "i16" || !data.mutable) {
    throw new Error("native RegExp VM requires the mutable UTF-16 array type");
  }
  const searchKey = regExpSearchKey(key, literals);
  const recipe = declareNativeRegExpVmResources(key, stringData.key, borrowedWords?.key, searchKey);
  const types = new Map([[stringData.key, stringData]]);
  if (borrowedWords) types.set(borrowedWords.key, borrowedWords);
  const records = executeNativeResourceRecipe(tx, recipe, types);
  const words = borrowedWords ?? requireNativeDeclaredReservation(records, key + ":words", "type");
  const frame = requireNativeDeclaredReservation(records, key + ":frame", "type");
  const frames = requireNativeDeclaredReservation(records, key + ":frames", "type");
  const stack = requireNativeDeclaredReservation(records, key + ":stack", "global");
  const emptyCaptures = requireNativeDeclaredReservation(records, key + ":empty-captures", "global");
  const classMatch = requireNativeDeclaredReservation(records, key + ":class-match", "function");
  const run = requireNativeDeclaredReservation(records, key + ":run", "function");
  const search = requireNativeDeclaredReservation(records, searchKey, "function");
  const linear = linearSearch
    ? reserveNativeRegExpLinearSearch(tx, key + ":linear", { words, stringData, frames })
    : undefined;
  const direct = reserveDirectRegExpMatchers(tx, key + ":direct", { words, stringData }, literals, linear?.search);

  function fill(stepCapThrow: readonly NeutralInstr[], indexedWords = false, indexedTest?: FuncHandle): void {
    const i32ArrayTypeIdx = words.typeIndex;
    const strDataTypeIdx = stringData.typeIndex;
    const stackPoolGlobalIdx = tx.physicalIndex(stack);
    const capsDummyGlobalIdx = tx.physicalIndex(emptyCaptures);
    tx.fillGlobal(stack, [{ op: "object.null", type: frames.typeIndex }]);
    tx.fillGlobal(emptyCaptures, [
      { op: "i32.const", value: 0 },
      { op: "sequence.new_default", type: i32ArrayTypeIdx },
    ]);
    tx.fillFunction(classMatch, buildRegExpClassMatchBody({ i32ArrayTypeIdx }));
    const shared = {
      i32ArrayTypeIdx,
      strDataTypeIdx,
      frameTypeIdx: frame.typeIndex,
      frameArrayTypeIdx: frames.typeIndex,
      classMatchFuncIdx: classMatch.handle,
    };
    linear?.fill(shared);
    tx.fillFunction(
      run,
      buildRegExpRunBody({
        ...shared,
        runFuncIdx: run.handle,
        stackPoolGlobalIdx,
        capsDummyGlobalIdx,
        reuseFrames: true,
        typedLocalJoins: true,
        linearSafeFuncIdx: linear?.safe.handle,
        stepCapThrow,
      }),
    );
    const indexed = indexedWords
      ? buildIndexedAnchoredLiteralAltSearch(i32ArrayTypeIdx, strDataTypeIdx, true, indexedTest)
      : { locals: [], body: [] };
    tx.fillFunction(
      search,
      buildRegExpSearchBody({
        i32ArrayTypeIdx,
        strDataTypeIdx,
        runFuncIdx: run.handle,
        linearSearchFuncIdx: linear?.search.handle,
        // Poison and indexed alternatives belong to the dynamic pattern compiler.
        poisonThrow: [{ op: "unreachable" }],
        head: { locals: indexed.locals, body: [...(direct?.dispatch ?? []), ...indexed.body] },
      }),
    );
    direct?.fill(stepCapThrow);
  }

  return Object.freeze({
    words,
    search,
    emptyCaptures,
    fill,
    types: Object.freeze([...(borrowedWords ? [] : [words]), frame, frames]),
    globals: Object.freeze([stack, emptyCaptures, ...(direct?.globals ?? [])]),
    functions: Object.freeze([classMatch, run, search, ...(linear?.functions ?? []), ...(direct?.functions ?? [])]),
  });
}
