// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8123) A sync generator function expression on the Prepared path. Its closure is an ordinary one: its call runs
// FunctionDeclarationInstantiation (parameters, patterns, defaults, captures, `this`) and then hands the bound
// environment to its body unit, a derived generator function. That unit's parameters are the function object and the
// entry's values, so the generator producer and the frame planner take it as they take a top-level `function*`
// declaration, and its `gen.start` hands out the function object whose `prototype` the generator object inherits.

import type { ts } from "../ts-api.js";
import type { IrFunctionBuilder } from "./builder.js";
import type { ScopeBinding } from "./from-ast.js";
import { liftFunction, type LiftedFunctionHost } from "./lifted-helper-function.js";
import { irDynamic, type IrType, type IrValueId } from "./nodes.js";
import { demoteToLegacy } from "./outcomes.js";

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
  readonly argumentsFrame?: object;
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
 * End the closure of the generator expression `expr`, whose entry `cx` has bound, with `return body(F, ...entry)`:
 * `F` is the function object and `entry` the value of every entry binding. A binding that holds the closure `self`
 * (a named expression's own name) is `F` in the body. The arguments object is not handed over: it refuses by name.
 */
export function lowerGeneratorClosureStart<C extends GeneratorClosureContext>(
  expr: ts.FunctionExpression,
  self: IrValueId,
  functionObject: IrValueId,
  cx: C,
  lowering: GeneratorBodyLowering<C>,
): void {
  if (cx.argumentsFrame)
    demoteToLegacy("body-shape-rejected", `ir/from-ast: a generator expression's arguments object (${cx.funcName})`);
  const selfNames: string[] = [];
  const entry: EntryValue[] = [];
  for (const [name, binding] of cx.scope) {
    if (binding.kind === "local" && binding.value === self) selfNames.push(name);
    else if (binding.kind === "local" && binding.type.kind !== "boxed")
      entry.push({ name, type: binding.type, value: binding.value, slot: false });
    else if (binding.kind === "slot") {
      const type = binding.asType ?? binding.type;
      entry.push({ name, type, value: cx.builder.emitSlotReadAs(binding.slotIndex, type), slot: true });
    } else
      demoteToLegacy(
        "body-shape-rejected",
        `ir/from-ast: a generator expression's frame cannot hold its ${binding.kind === "local" ? "captured cell" : binding.kind} "${name}" (${cx.funcName})`,
      );
  }
  const name = `${cx.funcName}__generator`;
  const parameters = entry.map((binding) => [binding.name, binding.type] as const);
  const body = liftFunction(cx, name, [["__function", irDynamic()], ...parameters], [irDynamic()], (builder, args) => {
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
    lowering.lowerStatements(expr.body.statements, bodyCx);
    return undefined;
  });
  const result = cx.builder.emitCall(body, [functionObject, ...entry.map((binding) => binding.value)], irDynamic());
  cx.builder.terminate({ kind: "return", values: [result!] });
}
