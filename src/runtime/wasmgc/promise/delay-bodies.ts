// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { closureBagInitInstr } from "../values/closure-layouts.js";
import type { FuncHandle, LocalDef, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { buildStandardTryTable } from "../../../wasm/physical/exception-control.js";
import { PROMISE_STATE_PENDING } from "./settlement-bodies.js";

export interface NativePromiseDelayCaptureLayout {
  readonly captureTypeIdx: TypeHandle;
  readonly promiseFieldIdx: 3;
  readonly valueFieldIdx: 4;
}

export interface NativePromiseDelayCallbackResources {
  readonly capture: NativePromiseDelayCaptureLayout;
  readonly boxNumberFuncIdx: FuncHandle;
  readonly resolveValueFuncIdx: FuncHandle;
}

export interface NativePromiseDelayProviderResources {
  readonly promiseTypeIdx: TypeHandle;
  readonly capture: NativePromiseDelayCaptureLayout;
  readonly timerCallbackFuncIdx: FuncHandle;
  readonly timerFuncIdx: FuncHandle;
  readonly boxNumberFuncIdx: FuncHandle;
  readonly rejectFuncIdx: FuncHandle;
  readonly exnTagIdx: number;
  readonly callbackArity: 0;
}

export function buildNativePromiseDelayCallbackLocals(): LocalDef[] {
  return [];
}

export function buildNativePromiseDelayCallbackBody(resources: NativePromiseDelayCallbackResources): NeutralInstr[] {
  return [
    { op: "local.get", index: 0 },
    { op: "object.as", type: resources.capture.captureTypeIdx },
    { op: "record.get", type: resources.capture.captureTypeIdx, field: resources.capture.promiseFieldIdx },
    { op: "local.get", index: 0 },
    { op: "object.as", type: resources.capture.captureTypeIdx },
    { op: "record.get", type: resources.capture.captureTypeIdx, field: resources.capture.valueFieldIdx },
    { op: "call", funcIdx: resources.boxNumberFuncIdx },
    { op: "call", funcIdx: resources.resolveValueFuncIdx },
    { op: "drop" },
  ];
}

export function buildNativePromiseDelayProviderLocals(promiseTypeIdx: TypeHandle): LocalDef[] {
  const externref: ValType = { kind: "externref" };
  return [
    { name: "$promise", type: { kind: "ref", typeIdx: promiseTypeIdx } },
    { name: "$reason", type: externref },
  ];
}

export function buildNativePromiseDelayProviderBody(resources: NativePromiseDelayProviderResources): NeutralInstr[] {
  const promiseLocal = 2;
  const reasonLocal = 3;
  const timerRegistration: NeutralInstr[] = [
    { op: "function.value", function: resources.timerCallbackFuncIdx },
    { op: "i32.const", value: resources.callbackArity },
    closureBagInitInstr(),
    { op: "local.get", index: promiseLocal },
    { op: "local.get", index: 1 },
    { op: "record.new", type: resources.capture.captureTypeIdx },
    { op: "value.from_object" },
    { op: "local.get", index: 0 },
    { op: "call", funcIdx: resources.boxNumberFuncIdx },
    { op: "call", funcIdx: resources.timerFuncIdx },
    { op: "drop" },
  ];
  return [
    { op: "i32.const", value: PROMISE_STATE_PENDING },
    { op: "value.null" },
    { op: "value.null" },
    closureBagInitInstr(),
    { op: "i32.const", value: 0 },
    { op: "record.new", type: resources.promiseTypeIdx },
    { op: "local.set", index: promiseLocal },
    buildStandardTryTable({ kind: "empty" }, timerRegistration, [
      {
        kind: "catch",
        tagIdx: resources.exnTagIdx,
        payloadType: { kind: "externref" },
        body: [
          { op: "local.set", index: reasonLocal },
          { op: "local.get", index: promiseLocal },
          { op: "local.get", index: reasonLocal },
          { op: "call", funcIdx: resources.rejectFuncIdx },
          { op: "drop" },
        ],
      },
      // A JavaScript timer provider can throw a foreign host exception rather
      // than the module's tagged `throw` payload. The Promise constructor must
      // still return a rejected Promise instead of leaking that exception
      // synchronously. No host exception-value import is introduced here: the
      // rejection reason is the native null/undefined boundary sentinel.
      {
        kind: "catch_all",
        body: [
          { op: "local.get", index: promiseLocal },
          { op: "value.null" },
          { op: "call", funcIdx: resources.rejectFuncIdx },
          { op: "drop" },
        ],
      },
    ]),
    { op: "local.get", index: promiseLocal },
    { op: "value.from_object" },
  ];
}
