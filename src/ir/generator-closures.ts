// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8123) A sync generator function expression on the Prepared path. Its closure is an ordinary one: its call runs
// FunctionDeclarationInstantiation (parameters, patterns, defaults, captures, `this`) and then hands the bound
// environment to its body unit, a derived generator function. That unit's parameters are the function object and the
// entry's values, so the generator producer and the frame planner take it as they take a top-level `function*`
// declaration, and its `gen.start` hands out the function object whose `prototype` the generator object inherits.
// A body they would not take refuses here, at its lowering: the closure becomes the run-time abort. (#8124) A
// generator method takes the same start: an object literal's is a closure, a class's a unit of its own that receives
// its function object from its trampoline (`leadingFunctionObject`) and binds its `this` as an entry binding.

import type { ts } from "../ts-api.js";
import type { ArgumentsFrame } from "./arguments-object.js";
import { GENERATOR_SUSPENSION, prepareLinearSuspendingIrFunction } from "./async-linear-prepare.js";
import type { IrFunctionBuilder } from "./builder.js";
import { irUnitFuncRef } from "./callable-bindings.js";
import { heldType } from "./closure-captures.js";
import type { ScopeBinding } from "./from-ast.js";
import { liftSourceBody, type LiftedFunctionHost } from "./lifted-helper-function.js";
import { irDynamic, type IrFunction, type IrType, type IrValueId } from "./nodes.js";
import { isClassGeneratorMethod } from "./generator-selection.js";
import { demoteToLegacy } from "./outcomes.js";
import { inCarrierTypes } from "./program/dynamic-carrier-types.js";
import { isFrameScalar } from "./program/prepared-async-frame-layout.js";

/** One entry binding as the body unit receives it; `slot` where the entry stored it in a slot. */
interface EntryValue {
  readonly name: string;
  readonly type: IrType;
  readonly value: IrValueId;
  readonly slot: boolean;
}

/** The slice of the closure body's lowering context the generator start reads. */
export interface GeneratorClosureContext extends LiftedFunctionHost {
  readonly builder: IrFunctionBuilder;
  readonly scope: Map<string, ScopeBinding>;
  readonly funcName: string;
  readonly argumentsFrame?: ArgumentsFrame;
}

/** What only from-ast can do for the body unit. */
export interface GeneratorBodyLowering<C extends GeneratorClosureContext> {
  /** The body unit's context: the closure's, over the unit's builder and a scope of its own. */
  bodyContext(builder: IrFunctionBuilder, scope: Map<string, ScopeBinding>, name: string): C;
  /** Store `binding` in a slot of the body unit, as the entry stored it (`lowerMutableParameterStorage`). */
  storeSlot(binding: EntryValue, cx: C): void;
  lowerStatements(statements: readonly ts.Statement[], cx: C): void;
}

/**
 * End the closure of a generator expression, or (#8124) a generator method's closure or class member unit, whose entry
 * `cx` has bound and whose body is `statements`, with `return body(F, ...entry)`: `F` is the function object and
 * `entry` the value of every entry binding. A binding that holds `self` (a named expression's own name; a class method
 * has none) is `F` in the body. The arguments object is not handed over: it refuses by name.
 */
export function lowerGeneratorClosureStart<C extends GeneratorClosureContext>(
  statements: readonly ts.Statement[],
  self: IrValueId | undefined,
  functionObject: IrValueId,
  cx: C,
  lowering: GeneratorBodyLowering<C>,
): void {
  if (cx.argumentsFrame)
    demoteToLegacy("body-shape-rejected", `ir/from-ast: a generator's arguments object (${cx.funcName})`);
  const selfNames: string[] = [];
  const entry: EntryValue[] = [];
  for (const [name, binding] of cx.scope) {
    if (binding.kind === "local" && binding.value === self) selfNames.push(name);
    else if (binding.kind === "local" && binding.type.kind !== "boxed")
      entry.push({ name, type: binding.type, value: binding.value, slot: false });
    else if (binding.kind === "slot") {
      const type = heldType(binding)!;
      entry.push({ name, type, value: cx.builder.emitSlotReadAs(binding.slotIndex, type), slot: true });
    } else
      demoteToLegacy(
        "body-shape-rejected",
        `ir/from-ast: a generator's frame cannot hold its ${binding.kind === "local" ? "captured cell" : binding.kind} "${name}" (${cx.funcName})`,
      );
  }
  const name = `${cx.funcName}__generator`;
  const parameters = entry.map((binding) => [binding.name, binding.type] as const);
  const body = liftSourceBody(
    cx,
    name,
    [["__function", irDynamic()], ...parameters],
    [irDynamic()],
    (builder, args) => {
      const [fn, ...values] = args as [IrValueId, ...IrValueId[]];
      builder.setFuncKind("generator");
      const scope = new Map<string, ScopeBinding>(
        selfNames.map((own) => [own, { kind: "local", value: fn, type: irDynamic() }]),
      );
      const bodyCx = lowering.bodyContext(builder, scope, name);
      entry.forEach((binding, index) => {
        const received = { ...binding, value: values[index]! };
        if (binding.slot) lowering.storeSlot(received, bodyCx);
        else scope.set(binding.name, { kind: "local", value: received.value, type: binding.type });
      });
      builder.emitGenStart(fn);
      lowering.lowerStatements(statements, bodyCx);
    },
  );
  const unframed = unframedBody(body);
  if (unframed) demoteToLegacy("body-shape-rejected", `ir/from-ast: ${name}: ${unframed}`);
  const call = [functionObject, ...entry.map((binding) => binding.value)];
  const result = cx.builder.emitCall(irUnitFuncRef(body), call, irDynamic());
  cx.builder.terminate({ kind: "return", values: [result!] });
}

/** (#8124) A class generator method's leading parameter, its function object (`leadingFunctionObject`). */
export function leadingFunctionObject(fn: ts.Node, builder: IrFunctionBuilder): IrValueId | undefined {
  return isClassGeneratorMethod(fn) ? builder.addParam("__function", irDynamic()) : undefined;
}

/**
 * Why the generator producer or the native frame plan would refuse `body` once the legalization has given every
 * dynamic value its carrier, or undefined: the checks the build runs on a `function*` declaration (#8038), run here
 * so that the closure, not the program, refuses.
 */
function unframedBody(body: IrFunction): string | undefined {
  const plan = prepareLinearSuspendingIrFunction(inCarrierTypes(body), GENERATOR_SUSPENSION)?.main.asyncPlan;
  if (!plan) return "the generator producer cannot represent its body";
  const value = plan.values.find(({ type }) => !isFrameScalar(type));
  return value && `its frame cannot hold value ${value.value} of type ${value.type.kind}`;
}
