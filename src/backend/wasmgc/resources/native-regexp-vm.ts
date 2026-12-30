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
  mode: "direct" | "linear" | "vm" = "vm",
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
    ...["stack", "spare"].map(
      (slot): NativeStringValueDeclaration => ({
        key: key + ":" + slot,
        role: ["regexp-vm", slot],
        space: "global",
        name: slot === "stack" ? "__re_stack_pool" : "__re_stack_spare",
        valueType: framesRef,
        mutable: true,
      }),
    ),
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
  const resources = declarations.filter(({ role: [, part] }) => {
    if (part === "stack" || part === "spare" || part === "run") return mode === "vm";
    if (part === "frame" || part === "frames" || part === "class-match") return mode !== "direct";
    return true;
  });
  return freezeNativeResourceRecipe({
    declarations: resources,
    reservationSteps: resources.map(({ key: resourceKey }) => ({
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
 * Reserve the search resources. A closed table of direct matchers omits the backtracking VM.
 * (#9140) With `linearSearch`, a search that exhausts its step budget goes on with the linear search.
 */
export function reserveNativeStaticRegExpVm(
  tx: PhysicalModuleReservations,
  key: string,
  stringData: TypeReservation,
  borrowedWords?: TypeReservation,
  literals: readonly NativeRegExpLiteralProgram[] = [],
  linearSearch = false,
  closedLiterals = false,
) {
  tx.assertTypeReservation(stringData);
  const { object: data } = stringData;
  if (data.kind !== "array" || data.element.kind !== "i16" || !data.mutable) {
    throw new Error("native RegExp VM requires the mutable UTF-16 array type");
  }
  const closed = closedLiterals && literals.length > 0 && literals.every(directPatternSteps);
  const mode = closed ? (linearSearch ? "linear" : "direct") : "vm";
  const searchKey = regExpSearchKey(key, literals) + (closed ? ":closed" : "");
  const recipe = declareNativeRegExpVmResources(key, stringData.key, borrowedWords?.key, searchKey, mode);
  const types = new Map([[stringData.key, stringData]]);
  if (borrowedWords) types.set(borrowedWords.key, borrowedWords);
  const records = executeNativeResourceRecipe(tx, recipe, types);
  const words = borrowedWords ?? requireNativeDeclaredReservation(records, key + ":words", "type");
  const emptyCaptures = requireNativeDeclaredReservation(records, key + ":empty-captures", "global");
  const search = requireNativeDeclaredReservation(records, searchKey, "function");
  const withFrames =
    mode === "direct"
      ? undefined
      : {
          frame: requireNativeDeclaredReservation(records, key + ":frame", "type"),
          frames: requireNativeDeclaredReservation(records, key + ":frames", "type"),
          classMatch: requireNativeDeclaredReservation(records, key + ":class-match", "function"),
        };
  const vm = closed
    ? undefined
    : {
        stack: requireNativeDeclaredReservation(records, key + ":stack", "global"),
        spare: requireNativeDeclaredReservation(records, key + ":spare", "global"),
        run: requireNativeDeclaredReservation(records, key + ":run", "function"),
      };
  const linear =
    linearSearch && withFrames
      ? reserveNativeRegExpLinearSearch(tx, key + ":linear", { words, stringData, frames: withFrames.frames })
      : undefined;
  const direct = reserveDirectRegExpMatchers(tx, key + ":direct", { words, stringData }, literals, linear?.search);

  function fill(stepCapThrow: readonly NeutralInstr[], dynamicPatterns = false, indexedTest?: FuncHandle): void {
    const i32ArrayTypeIdx = words.typeIndex;
    const strDataTypeIdx = stringData.typeIndex;
    tx.fillGlobal(emptyCaptures, [
      { op: "i32.const", value: 0 },
      { op: "sequence.new_default", type: i32ArrayTypeIdx },
    ]);
    if (withFrames) {
      const { frame, frames, classMatch } = withFrames;
      tx.fillFunction(classMatch, buildRegExpClassMatchBody({ i32ArrayTypeIdx, dynamicPatterns }));
      const shared = {
        i32ArrayTypeIdx,
        strDataTypeIdx,
        frameTypeIdx: frame.typeIndex,
        frameArrayTypeIdx: frames.typeIndex,
        classMatchFuncIdx: classMatch.handle,
      };
      linear?.fill({ ...shared, rangeFrames: true });
      if (vm) {
        for (const slot of [vm.stack, vm.spare]) tx.fillGlobal(slot, [{ op: "object.null", type: frames.typeIndex }]);
        tx.fillFunction(
          vm.run,
          buildRegExpRunBody({
            ...shared,
            runFuncIdx: vm.run.handle,
            stackPoolGlobalIdx: tx.physicalIndex(vm.stack),
            spareStackGlobalIdx: tx.physicalIndex(vm.spare),
            capsDummyGlobalIdx: tx.physicalIndex(emptyCaptures),
            reuseFrames: true,
            typedLocalJoins: true,
            linearSafeFuncIdx: linear?.safe.handle,
            stepCapThrow,
          }),
        );
      }
    }
    direct?.fill(stepCapThrow);
    if (!vm) {
      // Only a linear retry uses the dispatcher's result local.
      tx.fillFunction(search, {
        locals: linear ? [{ name: "result", type: { kind: "i32" } }] : [],
        body: [...direct!.dispatch, { op: "unreachable" }],
      });
      return;
    }
    const indexed = dynamicPatterns
      ? buildIndexedAnchoredLiteralAltSearch(i32ArrayTypeIdx, strDataTypeIdx, true, indexedTest)
      : { locals: [], body: [] };
    tx.fillFunction(
      search,
      buildRegExpSearchBody({
        filterAlternatives: true,
        i32ArrayTypeIdx,
        strDataTypeIdx,
        runFuncIdx: vm.run.handle,
        linearSearchFuncIdx: linear?.search.handle,
        // Poison and indexed alternatives belong to the dynamic pattern compiler.
        poisonThrow: [{ op: "unreachable" }],
        head: { locals: indexed.locals, body: [...(direct?.dispatch ?? []), ...indexed.body] },
      }),
    );
  }

  return Object.freeze({
    words,
    search,
    emptyCaptures,
    fill,
    types: Object.freeze([
      ...(borrowedWords ? [] : [words]),
      ...(withFrames ? [withFrames.frame, withFrames.frames] : []),
    ]),
    globals: Object.freeze([...(vm ? [vm.stack, vm.spare] : []), emptyCaptures, ...(direct?.globals ?? [])]),
    functions: Object.freeze([
      ...(withFrames ? [withFrames.classMatch] : []),
      ...(vm ? [vm.run] : []),
      search,
      ...(linear?.functions ?? []),
      ...(direct?.functions ?? []),
    ]),
  });
}
