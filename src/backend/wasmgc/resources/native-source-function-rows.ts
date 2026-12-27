// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NativeSourceObjectDependencies, NativeSourceObjectRow } from "./native-source-objects.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import {
  buildFunctionPrototypeLinkDefinition,
  buildSourceObjectInheritsDefinition,
  type SourceObjectDefinition,
} from "../../../runtime/wasmgc/values/source-object-bodies.js";
import {
  buildBuiltInNameDefinition,
  hasSourceClosureLayout,
} from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  buildLinkConstructorHeritageDefinition,
  buildSourceFunctionIsConstructorDefinition,
  sourceTextBody,
} from "../../../runtime/wasmgc/values/source-function-object-bodies.js";
import { nativeBuiltinFunctionOperands } from "./native-builtin-functions.js";

const EXTERNREF = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;
const F64 = { kind: "f64" } as const;

export function sourceFunctionRows(
  sourceFunctionInit: (
    d: NativeSourceObjectDependencies,
    tx: PhysicalModuleReservations,
    methodBagType?: number,
  ) => SourceObjectDefinition,
  fail: (detail: string) => never,
) {
  function sourceBag(d: NativeSourceObjectDependencies, tx: PhysicalModuleReservations) {
    return tx.physicalIndex(d.sourceBag ?? fail("missing function source bag"));
  }
  return {
    "js.object.init-function": {
      signature: { params: [EXTERNREF, EXTERNREF, F64, I32, I32], results: [] },
      body: (dependencies, tx) => sourceFunctionInit(dependencies, tx),
    },
    "js.object.init-source-function": {
      signature: { params: [EXTERNREF, EXTERNREF, F64, I32, I32, EXTERNREF], results: [] },
      body: (d, tx) => sourceFunctionInit(d, tx, sourceBag(d, tx)),
    },
    // (#9137) `define-data` of a property of a function: of its bag, the ordinary object that holds them.
    "js.object.function-define-data": {
      signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF, F64], results: [] },
      body: ({ kernel, descriptors }) => ({
        locals: [],
        body: [
          { op: "local.get", index: 0 },
          { op: "call", funcIdx: kernel.functions.bag.handle },
          { op: "local.get", index: 1 },
          { op: "local.get", index: 2 },
          { op: "local.get", index: 3 },
          { op: "call", funcIdx: descriptors.defineData.handle },
        ],
      }),
    },
    "js.object.has-source-text": {
      signature: { params: [EXTERNREF], results: [I32] },
      body: (d, tx) => sourceTextBody(nativeBuiltinFunctionOperands(tx, d.kernel), sourceBag(d, tx), true),
    },
    "js.object.source-text": {
      signature: { params: [EXTERNREF], results: [EXTERNREF] },
      body: (d, tx) => sourceTextBody(nativeBuiltinFunctionOperands(tx, d.kernel), sourceBag(d, tx), false),
    },
    // (#9741) The name a built-in function was made with, which a store to its `name` keeps; null for any other value.
    "js.object.built-in-name": {
      signature: { params: [EXTERNREF], results: [EXTERNREF] },
      body: ({ kernel }, tx) =>
        buildBuiltInNameDefinition(nativeBuiltinFunctionOperands(tx, kernel), kernel.functions.initialName.handle),
    },
    "js.object.link-function-prototype": {
      signature: { params: [EXTERNREF], results: [] },
      body: ({ layouts }) => buildFunctionPrototypeLinkDefinition(layouts.object.typeIndex),
    },
    "js.object.link-constructor-heritage": {
      signature: { params: [EXTERNREF, EXTERNREF], results: [] },
      body: ({ kernel, sourceBag: texts }, tx) => {
        const operands = nativeBuiltinFunctionOperands(tx, kernel);
        return buildLinkConstructorHeritageDefinition(
          operands,
          operands.derivedConstructorBag ?? fail("missing derived constructor bag"),
          texts && tx.physicalIndex(texts),
        );
      },
    },
    "js.object.has-source-closure-layout": {
      signature: { params: [EXTERNREF], results: [I32] },
      body: ({ kernel }, tx) => ({
        locals: [],
        body: [{ op: "local.get", index: 0 }, ...hasSourceClosureLayout(nativeBuiltinFunctionOperands(tx, kernel))],
      }),
    },
    "js.object.is-constructor": {
      signature: { params: [EXTERNREF], results: [I32] },
      body: ({ kernel }, tx) => buildSourceFunctionIsConstructorDefinition(nativeBuiltinFunctionOperands(tx, kernel)),
    },
    "js.object.inherits": {
      signature: { params: [EXTERNREF, EXTERNREF], results: [I32] },
      body: ({ kernel }, tx) => buildSourceObjectInheritsDefinition(nativeBuiltinFunctionOperands(tx, kernel)),
    },
    "js.object.function-inherits": {
      signature: { params: [EXTERNREF, EXTERNREF], results: [I32] },
      body: ({ kernel }, tx) =>
        buildSourceObjectInheritsDefinition(nativeBuiltinFunctionOperands(tx, kernel), { fromFunction: true }),
    },
    "js.object.closes-cycle": {
      signature: { params: [EXTERNREF, EXTERNREF], results: [I32] },
      body: ({ kernel }, tx) =>
        buildSourceObjectInheritsDefinition(nativeBuiltinFunctionOperands(tx, kernel), {
          fromFunction: true,
          endsAtProxy: true,
        }),
    },
    "js.object.init-ascii-method": {
      signature: { params: [EXTERNREF, EXTERNREF, F64, I32, I32, EXTERNREF], results: [] },
      body: (dependencies, tx) => {
        if (!dependencies.asciiMethodBag) fail("missing ASCII method authorization bag");
        return sourceFunctionInit(dependencies, tx, tx.physicalIndex(dependencies.asciiMethodBag));
      },
    },
  } satisfies Record<string, NativeSourceObjectRow>;
}
