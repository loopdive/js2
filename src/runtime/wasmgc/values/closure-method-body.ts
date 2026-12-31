// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { orProxyTest } from "./proxy-realm-bodies.js";
import type { FuncHandle, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { copied } from "../../../wasm/model/instruction-builders.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { buildStandardTryTable } from "../../../wasm/physical/exception-control.js";
import type { ClosureInvocationArityEntry, ClosureInvocationLayout } from "./closure-invocation-types.js";
import {
  buildClosureFuncrefExtraction,
  buildClosureRootTest,
  buildClosureMethodArgumentState,
  buildClosureMethodCallBody,
  type ClosureArgumentState,
} from "./closure-invocation-bodies.js";
import { buildClosureMethodArgument, type ClosureArgumentConversion } from "./closure-argument-bodies.js";
import { buildClosureResultBody, type ClosureResultConversion } from "./closure-result-bodies.js";
import { buildInstallableClosureReceiver } from "./closure-receiver-bodies.js";
import {
  buildArgumentVector,
  buildBuiltinCallerCall,
  type BuiltinCallerArm,
  type BuiltinCallSite,
} from "./builtin-caller-bodies.js";

export interface NativeClosureMethodEntry extends ClosureInvocationArityEntry {
  readonly params: readonly ValType[];
  readonly arguments: ClosureArgumentConversion;
  readonly result: ClosureResultConversion;
}
export interface ClosureInvocationState extends ClosureArgumentState {
  readonly currentThis: number;
  readonly anyValueTypeIdx: number;
  readonly undefinedGlobal: number;
  /** Native strict boundaries retain undefined and null as distinct receivers. */
  readonly receiverPolicy?: "exact" | "legacy-undefined-sentinel";
  /** (#7844) `__construct_callee`, where the program records [[Construct]]'s callee for new.target. */
  readonly construct?: { readonly callee: number; readonly target: number };
}
export interface ClosureInvocationFailure {
  readonly message:
    | { readonly kind: "global"; readonly index: number }
    | { readonly kind: "callable"; readonly handle: FuncHandle };
  readonly newTypeError: FuncHandle;
  readonly exceptionTag: number;
  /**
   * (#7354 P1) The closure root, where the realm holds built-in methods as function objects. Every source closure has
   * its dispatch arm, so a closure-root callee that reaches the failure is a built-in, which the dispatcher cannot run:
   * the run-time abort, never the TypeError a value that is not callable gets. (#7354 O2) Likewise where the realm
   * calls accessor halves: there the arms are the signatures of the dispatchable source closures, and a closure of any
   * other signature aborts. (#8511) `abort` is that abort's function, whose name says so in the trap's innermost frame.
   */
  readonly builtins?: { readonly rootTypeIdx: number; readonly abort: FuncHandle };
  /** (#7557) Where module-init installs the realm's built-in caller: a built-in callee is the caller's call. */
  readonly builtinCaller?: BuiltinCallerArm;
  /** (#8602) The realm's proxy carrier, where it holds proxies: a proxy callee too is the caller's call. */
  readonly proxyTypeIdx?: number;
}

/**
 * The dispatch's last arm, for the callee in the externref local `callee`: a built-in (a closure-root callee) is the
 * run-time abort, or (#7557) at a `site`, the installed built-in caller's call, as (#8602) a proxy is; any other value
 * is the TypeError.
 */
export function buildClosureInvocationFailure(
  failure: ClosureInvocationFailure,
  callee: number,
  site?: BuiltinCallSite,
): NeutralInstr[] {
  const typeError: NeutralInstr[] = [
    ...(failure.message.kind === "global"
      ? ([{ op: "global.get", index: failure.message.index }, { op: "value.from_object" }] satisfies NeutralInstr[])
      : ([{ op: "call", funcIdx: failure.message.handle }] satisfies NeutralInstr[])),
    { op: "call", funcIdx: failure.newTypeError },
    { op: "throw", tagIdx: failure.exceptionTag },
  ];
  if (failure.builtins === undefined) return typeError;
  const root = buildClosureRootTest(callee, failure.builtins.rootTypeIdx);
  const abort: NeutralInstr[] = [{ op: "call", funcIdx: failure.builtins.abort }, { op: "unreachable" }];
  if (!failure.builtinCaller || !site)
    return [...root, { op: "if", blockType: { kind: "empty" }, then: abort }, ...typeError];
  const call = buildBuiltinCallerCall(failure.builtinCaller, site, callee, abort);
  return [
    ...root,
    ...orProxyTest(callee, failure.proxyTypeIdx),
    { op: "if", blockType: { kind: "val", type: { kind: "externref" } }, then: call, else: typeError },
  ];
}

/**
 * Save/restore the invocation protocol without converting or replacing a thrown value. The guard is a standard
 * `try_table` on the module's exception tag: V8 refuses a module that mixes it with a legacy `try`, and every
 * user `try` on this regime is a `try_table`.
 */
export function buildClosureInvocationBoundary(
  state: ClosureInvocationState,
  exceptionTag: number,
  slots: {
    readonly previousThis: number;
    readonly previousArgc: number;
    readonly previousExtras: number;
    readonly result: number;
  },
  body: readonly NeutralInstr[],
): NeutralInstr[] {
  const restore = (): NeutralInstr[] => [
    { op: "local.get", index: slots.previousThis },
    { op: "global.set", index: state.currentThis },
    { op: "local.get", index: slots.previousArgc },
    { op: "global.set", index: state.argc },
    { op: "local.get", index: slots.previousExtras },
    { op: "global.set", index: state.extrasArgv },
  ];
  return [
    { op: "global.get", index: state.currentThis },
    { op: "local.set", index: slots.previousThis },
    { op: "global.get", index: state.argc },
    { op: "local.set", index: slots.previousArgc },
    { op: "global.get", index: state.extrasArgv },
    { op: "local.set", index: slots.previousExtras },
    buildStandardTryTable(
      { kind: "empty" },
      [...copied(body), { op: "local.set", index: slots.result, nativeInvocationResult: true }],
      [
        {
          kind: "catch",
          tagIdx: exceptionTag,
          payloadType: { kind: "externref" },
          body: [...restore(), ...forgetConstruct(state), { op: "throw", tagIdx: exceptionTag }],
        },
      ],
    ),
    ...restore(),
    { op: "local.get", index: slots.result },
  ];
}

/**
 * (#7844) A throw between [[Construct]]'s record of its callee and that callee's first instruction, which takes it,
 * unwinds through this catch: clear the record, so a later [[Call]] of the same callee cannot read it as its
 * new.target. Only the catch path clears it; a normal return has already been taken.
 */
function forgetConstruct(state: ClosureInvocationState): NeutralInstr[] {
  return state.construct === undefined
    ? []
    : [
        { op: "object.null", type: COMPARABLE_OBJECT },
        { op: "global.set", index: state.construct.target },
        { op: "object.null", type: COMPARABLE_OBJECT },
        { op: "global.set", index: state.construct.callee },
      ];
}

/**
 * (#8646) The function reference in `funcLocal`, null for a callee that is no closure, has the lifted type of the entry's
 * signature. That type is the whole test: what a closure captures, and in which struct, does not matter to its call.
 */
export function buildNativeClosureMethodMatch(
  entry: NativeClosureMethodEntry,
  funcLocal: number,
  argumentLocals: readonly number[],
): NeutralInstr[] {
  return [
    { op: "local.get", index: funcLocal },
    { op: "object.is", type: entry.funcTypeIdx },
    ...entry.params.flatMap((type, index): NeutralInstr[] =>
      type.kind !== "ref"
        ? []
        : [
            { op: "local.get", index: argumentLocals[index]! },
            { op: "value.to_object" },
            { op: "object.is", type: type.typeIdx },
            { op: "i32.and" },
          ],
    ),
  ];
}

/** Real method dispatch, using the same call/conversion/state policies as the old caller. */
export function buildNativeClosureMethodDefinition(
  arity: number,
  layout: ClosureInvocationLayout,
  entries: readonly NativeClosureMethodEntry[],
  state: ClosureInvocationState,
  failure: ClosureInvocationFailure,
): { readonly locals: LocalDef[]; readonly body: NeutralInstr[] } {
  const anyLocal = arity + 2,
    funcLocal = anyLocal + 1;
  const slots = {
    previousThis: anyLocal + 2,
    previousArgc: anyLocal + 3,
    previousExtras: anyLocal + 4,
    result: anyLocal + 5,
  };
  const omittedLocal = anyLocal + 6;
  let dispatch = buildClosureInvocationFailure(
    failure,
    1,
    failure.builtinCaller && {
      receiver: [{ op: "local.get", index: 0 }],
      vector: buildArgumentVector(
        failure.builtinCaller.vector,
        Array.from({ length: arity }, (_, index): NeutralInstr[] => [{ op: "local.get", index: index + 2 }]),
      ),
      undefinedGlobal: state.undefinedGlobal,
    },
  );
  // Different formal counts have disjoint lifted Wasm signatures. Try the matching
  // count first, preserving the precedence of overlapping carriers within each count.
  const ordered = [
    ...entries.filter((entry) => entry.closureArity === arity),
    ...entries.filter((entry) => entry.closureArity !== arity),
  ];
  for (const entry of ordered.reverse()) {
    const argumentLocals = entry.params.map((_, index) => (index < arity ? index + 2 : omittedLocal));
    const argumentsBody = entry.params.flatMap((type, index) =>
      buildClosureMethodArgument(argumentLocals[index]!, index, type, state.argc, entry.arguments),
    );
    const call = buildClosureMethodCallBody(
      entry,
      anyLocal,
      funcLocal,
      buildClosureMethodArgumentState(arity, entry.closureArity, state),
      argumentsBody,
    );
    call.push(...buildClosureResultBody(entry.result));
    dispatch = [
      ...buildNativeClosureMethodMatch(entry, funcLocal, argumentLocals),
      { op: "if", blockType: { kind: "val", type: { kind: "externref" } }, then: call, else: dispatch },
    ];
  }
  return {
    locals: [
      { name: "__any", type: { kind: "anyref" } },
      { name: "__funcref", type: { kind: "funcref" } },
      { name: "__previous_this", type: { kind: "externref" } },
      { name: "__previous_argc", type: { kind: "i32" } },
      { name: "__previous_extras", type: { kind: "ref_null", typeIdx: state.extrasVecTypeIdx } },
      { name: "__result", type: { kind: "externref" } },
      { name: "__omitted", type: { kind: "externref" } },
    ],
    body: buildClosureInvocationBoundary(state, failure.exceptionTag, slots, [
      ...(state.receiverPolicy === "exact"
        ? [{ op: "local.get", index: 0 } as NeutralInstr]
        : buildInstallableClosureReceiver(0, state.anyValueTypeIdx)),
      { op: "global.set", index: state.currentThis },
      { op: "global.get", index: state.undefinedGlobal },
      { op: "value.from_object" },
      { op: "local.set", index: omittedLocal },
      // A direct method entry owns its actual count. An outer call's marker
      // cannot describe this call; the boundary restores it afterward.
      { op: "i32.const", value: arity },
      { op: "global.set", index: state.argc },
      { op: "local.get", index: 1 },
      { op: "value.to_object" },
      { op: "local.set", index: anyLocal },
      ...buildClosureFuncrefExtraction(layout, entries, anyLocal, funcLocal),
      ...dispatch,
    ]),
  };
}
