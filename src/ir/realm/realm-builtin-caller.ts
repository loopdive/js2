// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7557) The realm's built-in caller, made by the module-init prologue where the realm may hold built-ins a program
 * calls through values. It is one derived function of the initializer, `(callee, this, args) -> value`, whose body is
 * one helper call the dynamic-value legalization writes as the built-ins' algorithms (`dynamic-builtin-call.ts`), so
 * each built-in's algorithm can convert with the program's own ToString / ToNumber. Its closure is installed into the
 * realm (`js.closure.install-builtin-caller`); the dispatcher's built-in arm calls it with the built-in the call
 * reached, the call's `this` and a vector of its arguments.
 */
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { IR_CLOSURE_INSTALL_BUILTIN_CALLER } from "../core/closure-invocation-callables.js";
import { irDynamic, type IrClosureSignature } from "../nodes.js";
import type { FunctionValueHost } from "../functions/function-declaration-values.js";
import { liftHelperFunction } from "../functions/lifted-helper-function.js";
import {
  BUILTIN_CALL_PARAMETERS,
  REALM_BUILTIN_CALL_HELPER,
  REALM_BUILTIN_CALLER_NAME,
} from "../program/dynamic-realm-calls.js";

const DYNAMIC = irDynamic();

/** The caller's closure, installed into the realm. */
export function emitRealmBuiltinCaller(cx: FunctionValueHost): void {
  const signature: IrClosureSignature = { params: BUILTIN_CALL_PARAMETERS.map(() => DYNAMIC), returnType: DYNAMIC };
  // (#8781) A program that makes realms runs it in the realm of the built-in it calls.
  const caller = liftHelperFunction(cx, REALM_BUILTIN_CALLER_NAME, REALM_BUILTIN_CALL_HELPER, BUILTIN_CALL_PARAMETERS, {
    closure: signature,
    realmOfParameter: BUILTIN_CALL_PARAMETERS.indexOf("callee"),
  });
  const closure = cx.builder.emitClosureNew(caller, signature, [], []);
  const callable = cx.builder.emitCoerceToExternref(cx.builder.emitCallablePack(closure, signature));
  cx.builder.emitCall(irIntrinsicFuncRef(IR_CLOSURE_INSTALL_BUILTIN_CALLER), [callable], null);
}
