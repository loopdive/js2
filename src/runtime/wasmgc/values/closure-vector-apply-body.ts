// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { ArgumentVectorLayout } from "./argument-vector-bodies.js";
import type { ClosureInvocationLayout } from "./closure-invocation-types.js";
import { buildClosureFuncrefExtraction, buildClosureMethodCallBody } from "./closure-invocation-bodies.js";
import { buildClosureMethodArgument } from "./closure-argument-bodies.js";
import { buildClosureResultBody } from "./closure-result-bodies.js";
import { buildInstallableClosureReceiver } from "./closure-receiver-bodies.js";
import {
  buildClosureInvocationBoundary,
  buildClosureInvocationFailure,
  buildNativeClosureMethodMatch,
  type ClosureInvocationFailure,
  type ClosureInvocationState,
  type NativeClosureMethodEntry,
} from "./closure-method-body.js";

/** Same argc/extras protocol as direct methods, with an actual run-time vector length. */
function argumentState(
  formalCount: number,
  state: ClosureInvocationState,
  length: number,
  data: number,
  inputArrayTypeIdx: number,
  extras: number,
): NeutralInstr[] {
  return [
    { op: "local.get", index: length },
    { op: "i32.const", value: formalCount },
    { op: "i32.lt_u" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [{ op: "local.get", index: length }],
      else: [{ op: "i32.const", value: formalCount }],
    },
    { op: "global.set", index: state.argc },
    { op: "local.get", index: length },
    { op: "i32.const", value: formalCount },
    { op: "i32.gt_u" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "ref_null", typeIdx: state.extrasVecTypeIdx } },
      then: [
        { op: "local.get", index: length },
        { op: "i32.const", value: formalCount },
        { op: "i32.sub" },
        { op: "sequence.new_default", type: state.extrasArrTypeIdx },
        { op: "local.set", index: extras },
        { op: "local.get", index: extras },
        { op: "object.non_null" },
        { op: "i32.const", value: 0 },
        { op: "local.get", index: data },
        { op: "object.non_null" },
        { op: "i32.const", value: formalCount },
        { op: "local.get", index: length },
        { op: "i32.const", value: formalCount },
        { op: "i32.sub" },
        { op: "sequence.copy", to: state.extrasArrTypeIdx, from: inputArrayTypeIdx },
        { op: "local.get", index: length },
        { op: "i32.const", value: formalCount },
        { op: "i32.sub" },
        { op: "local.get", index: extras },
        { op: "object.non_null" },
        { op: "record.new", type: state.extrasVecTypeIdx },
      ],
      else: [{ op: "object.null", type: state.extrasVecTypeIdx }],
    },
    { op: "global.set", index: state.extrasArgv },
  ];
}

/**
 * The vector an apply reads its arguments from: the issued vector carrier (a typed parameter), or (#7560) the built-in
 * caller's argument vector (an externref `$ObjVec`), which a built-in callee is handed back with.
 */
type ClosureVectorApplyInput =
  | { readonly kind: "typed"; readonly vectorTypeIdx: number; readonly arrayTypeIdx: number }
  | { readonly kind: "arguments"; readonly vector: ArgumentVectorLayout };

/**
 * Internal apply on the issued argument-vector carrier, not a generic JavaScript
 * array-like implementation. The typed third parameter certifies this boundary;
 * generic length/index access remains the property owner's separate obligation.
 */
export function buildNativeClosureVectorApplyDefinition(
  layout: ClosureInvocationLayout,
  entries: readonly NativeClosureMethodEntry[],
  state: ClosureInvocationState,
  failure: ClosureInvocationFailure,
  input: ClosureVectorApplyInput,
): { readonly locals: LocalDef[]; readonly body: NeutralInstr[] } {
  const [vectorTypeIdx, arrayTypeIdx] =
    input.kind === "typed"
      ? [input.vectorTypeIdx, input.arrayTypeIdx]
      : [input.vector.objVecTypeIdx, input.vector.objVecArrTypeIdx];
  const vector: NeutralInstr[] =
    input.kind === "typed"
      ? [{ op: "local.get", index: 2 }]
      : [{ op: "local.get", index: 2 }, { op: "value.to_object" }, { op: "object.as", type: vectorTypeIdx }];
  const anyLocal = 3,
    funcLocal = 4,
    length = 5,
    data = 6,
    extras = 7;
  const slots = { previousThis: 8, previousArgc: 9, previousExtras: 10, result: 11 };
  const argumentBase = 12;
  const maxArguments = Math.max(0, ...entries.map((entry) => entry.params.length));
  const argumentLocals = Array.from({ length: maxArguments }, (_, index) => argumentBase + index);
  let dispatch = buildClosureInvocationFailure(
    failure,
    0,
    input.kind === "arguments"
      ? {
          receiver: [{ op: "local.get", index: 1 }],
          vector: [{ op: "local.get", index: 2 }],
          undefinedGlobal: state.undefinedGlobal,
        }
      : undefined,
  );
  for (const entry of [...entries].reverse()) {
    const args = entry.params.flatMap((type, index) =>
      buildClosureMethodArgument(argumentLocals[index]!, index, type, state.argc, entry.arguments),
    );
    const call = buildClosureMethodCallBody(
      entry,
      anyLocal,
      funcLocal,
      argumentState(entry.closureArity, state, length, data, arrayTypeIdx, extras),
      args,
    );
    call.push(...buildClosureResultBody(entry.result));
    dispatch = [
      ...buildNativeClosureMethodMatch(entry, anyLocal, funcLocal, argumentLocals),
      { op: "if", blockType: { kind: "val", type: { kind: "externref" } }, then: call, else: dispatch },
    ];
  }
  const readArguments = argumentLocals.flatMap((local, index): NeutralInstr[] => [
    { op: "local.get", index: length },
    { op: "i32.const", value: index },
    { op: "i32.gt_u" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: [
        { op: "local.get", index: data },
        { op: "object.non_null" },
        { op: "i32.const", value: index },
        { op: "sequence.get", type: arrayTypeIdx },
      ],
      else: [{ op: "global.get", index: state.undefinedGlobal }, { op: "value.from_object" }],
    },
    { op: "local.set", index: local },
  ]);
  return {
    locals: [
      { name: "__callee", type: { kind: "anyref" } },
      { name: "__funcref", type: { kind: "funcref" } },
      { name: "__length", type: { kind: "i32" } },
      { name: "__data", type: { kind: "ref_null", typeIdx: arrayTypeIdx } },
      { name: "__extras", type: { kind: "ref_null", typeIdx: state.extrasArrTypeIdx } },
      { name: "__previous_this", type: { kind: "externref" } },
      { name: "__previous_argc", type: { kind: "i32" } },
      { name: "__previous_extras", type: { kind: "ref_null", typeIdx: state.extrasVecTypeIdx } },
      { name: "__result", type: { kind: "externref" } },
      ...argumentLocals.map((_, index): LocalDef => ({ name: `__arg${index}`, type: { kind: "externref" } })),
    ],
    body: buildClosureInvocationBoundary(state, failure.exceptionTag, slots, [
      ...(state.receiverPolicy === "exact"
        ? [{ op: "local.get", index: 1 } as NeutralInstr]
        : buildInstallableClosureReceiver(1, state.anyValueTypeIdx)),
      { op: "global.set", index: state.currentThis },
      ...structuredClone(vector),
      { op: "object.is_null" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          { op: "i32.const", value: 0 },
          { op: "local.set", index: length },
        ],
        else: [
          ...structuredClone(vector),
          { op: "object.non_null" },
          { op: "record.get", type: vectorTypeIdx, field: 0 },
          { op: "local.set", index: length },
          ...structuredClone(vector),
          { op: "object.non_null" },
          { op: "record.get", type: vectorTypeIdx, field: 1 },
          { op: "local.set", index: data },
        ],
      },
      ...readArguments,
      { op: "local.get", index: 0 },
      { op: "value.to_object" },
      { op: "local.set", index: anyLocal },
      ...buildClosureFuncrefExtraction(layout, entries, anyLocal, funcLocal),
      ...dispatch,
    ]),
  };
}
