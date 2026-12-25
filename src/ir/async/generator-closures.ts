// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8123) A sync generator function expression on the Prepared path, (#8125) a generator declaration and (#8124) a
// generator method. Its closure or unit is an ordinary function: its call runs FunctionDeclarationInstantiation
// (parameters, patterns, defaults, captures, `this`) and then hands the bound environment to its body unit, a derived
// generator function. That unit's parameters are the function object and the entry's values, so the generator
// producer and the frame planner take it as they take a top-level `function*` declaration, and its `gen.start` hands
// out the function object whose `prototype` the generator object inherits. A body they would not take refuses here,
// at its lowering: the closure or unit becomes the run-time abort. An object literal's generator method is a closure;
// a class's is a unit of its own that receives its function object from its trampoline (`leadingFunctionObject`) and
// binds its `this` as an entry binding.
//
// (#8333) An async function's body is such a unit too, a coroutine: each `await` suspends its frame with the awaited
// value, and its closure answers the promise AsyncFunctionStart makes for it (`IR_DYN_ASYNC_START`), which resumes
// the frame as the awaited promises settle (`dynamic-async-functions.ts`). (#8386) So is an async generator's, whose
// frame suspends at each `yield` too, and whose closure answers an object of its own over that coroutine
// (`dynamic-async-generators.ts`).

import {
  IR_DYN_ASYNC_GENERATOR_START,
  IR_DYN_ASYNC_REJECTED,
  IR_DYN_ASYNC_START,
} from "../../shared/contracts/async-function-helper.js";
import type { ts } from "../../ts-api.js";
import { entryCount, type ArgumentsFrame } from "../functions/arguments-object.js";
import { unframedGeneratorBody } from "./async-linear-prepare.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef, irUnitFuncRef } from "../callable-bindings.js";
import { heldType } from "../functions/closure-captures.js";
import { bindInitializedCell } from "../functions/entry-lexical-cells.js";
import type { ScopeBinding } from "../from-ast.js";
import { isFrameViewed } from "../core/frame-forms.js";
import { liftSourceBody, type LiftedFunctionHost } from "../functions/lifted-helper-function.js";
import { irDynamic, irVal, type IrType, type IrValueId } from "../nodes.js";
import { asyncEntryCanThrow, isClassFrameMethod } from "./generator-selection.js";
import { demoteToLegacy } from "../outcomes.js";
import type { SlotStorage } from "../classes/sealed-shapes.js";

/**
 * One entry binding as the body unit receives it; `slot` where the entry stored it in a slot. (#8348) A binding
 * the frame holds as a view (`core/frame-forms.ts`), such as a captured one's cell, arrives as that view; `held` is
 * then its own type.
 */
interface EntryValue {
  readonly name: string;
  readonly type: IrType;
  readonly value: IrValueId;
  readonly slot: boolean;
  readonly held?: IrType;
  /** (#8900) The body whose own `var` a slot is, such as `var arguments`. */
  readonly bodyVar?: ts.Block;
  /** (#8900) A formal the function's arguments object maps: the value is the cell both read and write. */
  readonly mapped?: Extract<ScopeBinding, { kind: "mappedParameter" }>;
  /** (#8477) The cell that says whether the binding of the entry before this one, of the same name, is initialized. */
  readonly initialized?: true;
  /** (#9115) How a captured cell holds its values. */
  readonly content?: SlotStorage;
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
  /** The body unit's context: the closure's, over the unit's builder, a scope and an arguments frame of its own. */
  bodyContext(
    builder: IrFunctionBuilder,
    scope: Map<string, ScopeBinding>,
    name: string,
    argumentsFrame: ArgumentsFrame | undefined,
  ): C;
  /** Store `binding` in a slot of the body unit, as the entry stored it (`lowerMutableParameterStorage`). */
  storeSlot(binding: EntryValue, cx: C): void;
  /** The source body, in the body unit: a statement list, or (#8333) an async arrow's concise body. */
  lowerBody(cx: C): void;
  readonly kind: FrameKind;
}

/**
 * What the closure answers over its body unit's frame: a generator object, (#8333) an async function's promise or
 * (#8386) an async generator object. The last two resume the frame from a driver, as a coroutine.
 */
export type FrameKind = "generator" | "async-function" | "async-generator";

/**
 * End the closure or unit of a generator expression, (#8125) declaration or (#8124) method, whose entry `cx` has bound,
 * with `return body(F, ...entry, ...argumentsFrame)`: `F` is the function object, `entry` the value of every entry
 * binding, followed by the argument values captured before suspension. A binding that holds `self` (a named expression's
 * own name; a declaration or class method has none) is `F` in the body. (#8722) A module's binding stays in its home,
 * which the body unit reaches too. (#8333, #8386) `lowering.kind` says what a coroutine's closure returns instead
 * ({@link FrameKind}).
 */
export function lowerGeneratorClosureStart<C extends GeneratorClosureContext>(
  self: IrValueId | undefined,
  functionObject: IrValueId,
  cx: C,
  lowering: GeneratorBodyLowering<C>,
): void {
  const values = [startGeneratorBody(self, functionObject, cx, lowering)];
  cx.builder.terminate({ kind: "return", values });
}

/** Lift the body unit of {@link lowerGeneratorClosureStart} and start it: its generator object or coroutine's promise. */
export function startGeneratorBody<C extends GeneratorClosureContext>(
  self: IrValueId | undefined,
  functionObject: IrValueId,
  cx: C,
  lowering: GeneratorBodyLowering<C>,
): IrValueId {
  const transfer = generatorArguments(cx);
  const selfNames: string[] = [];
  const entry: EntryValue[] = [];
  const passView = (
    name: string,
    value: IrValueId,
    type: IrType,
    role?: Pick<EntryValue, "initialized" | "content">,
  ): void => {
    const view = cx.builder.emitCoerceToExternref(value, true);
    entry.push({ name, type: cx.builder.typeOf(view), value: view, slot: false, held: type, ...role });
  };
  const homes: [string, ScopeBinding][] = [];
  for (const [name, binding] of cx.scope) {
    if (binding.kind === "local" && binding.value === self) selfNames.push(name);
    else if (binding.kind === "local" && isFrameViewed(binding.type)) {
      passView(name, binding.value, binding.type, { content: binding.content });
      const initialized = binding.entry?.initialized;
      if (initialized !== undefined) passView(name, initialized, cx.builder.typeOf(initialized), { initialized: true });
    } else if (binding.kind === "local") entry.push({ name, type: binding.type, value: binding.value, slot: false });
    else if (binding.kind === "slot") {
      const type = heldType(binding)!;
      const value = cx.builder.emitSlotReadAs(binding.slotIndex, type);
      entry.push({ name, type, value, slot: true, bodyVar: binding.bodyVar });
    } else if (binding.kind === "mappedParameter") {
      const { cell } = binding;
      entry.push({ name, type: cx.builder.typeOf(cell), value: cell, slot: false, mapped: binding });
    } else if (binding.kind === "moduleGlobal") homes.push([name, binding]);
    else
      demoteToLegacy(
        "body-shape-rejected",
        `ir/from-ast: a generator's frame cannot hold its ${binding.kind} "${name}" (${cx.funcName})`,
      );
  }
  const name = `${cx.funcName}__generator`;
  const parameters = entry.map((binding) => [binding.name, binding.type] as const);
  const body = liftSourceBody(
    cx,
    name,
    [
      ["__function", irDynamic()],
      ...parameters,
      ...transfer.values.map(
        (value, i) => [i === 0 ? "__arguments" : `__argument_${i}`, cx.builder.typeOf(value)] as const,
      ),
    ],
    [irDynamic()],
    (builder, args) => {
      const [fn, ...values] = args as [IrValueId, ...IrValueId[]];
      builder.setFuncKind("generator");
      const scope = new Map<string, ScopeBinding>(homes);
      for (const own of selfNames) scope.set(own, { kind: "local", value: fn, type: irDynamic() });
      const frame = transfer.restore(values.slice(entry.length));
      const bodyCx = lowering.bodyContext(builder, scope, name, frame);
      entry.forEach((binding, index) => {
        const received = { ...binding, value: values[index]! };
        if (binding.slot) lowering.storeSlot(received, bodyCx);
        else if (binding.mapped) scope.set(binding.name, { ...binding.mapped, cell: received.value });
        else {
          const value = binding.held ? builder.emitFrameHeld(received.value, binding.held) : received.value;
          if (binding.initialized) bindInitializedCell(binding.name, value, scope);
          else
            scope.set(binding.name, {
              kind: "local",
              value,
              type: binding.held ?? binding.type,
              content: binding.content,
            });
        }
      });
      if (lowering.kind === "generator") builder.emitGenStart(fn);
      else emitCoroutineStart(builder);
      lowering.lowerBody(bodyCx);
    },
  );
  const unframed = unframedGeneratorBody(body);
  if (unframed) demoteToLegacy("body-shape-rejected", `ir/from-ast: ${name}: ${unframed}`);
  const call = [functionObject, ...entry.map((binding) => binding.value), ...transfer.values];
  const generator = cx.builder.emitCall(irUnitFuncRef(body), call, irDynamic())!;
  const start = (helper: string, args: readonly IrValueId[]) =>
    cx.builder.emitCall(irRuntimeFuncRef(helper), args, irDynamic())!;
  if (lowering.kind === "generator") return generator;
  return lowering.kind === "async-function"
    ? start(IR_DYN_ASYNC_START, [generator])
    : start(IR_DYN_ASYNC_GENERATOR_START, [functionObject, generator]);
}

/**
 * Start the frame of a coroutine. It is no object a program reads, so its frame starts from a null-prototype object:
 * the frame's object is made without the read of `prototype` a generator function's is made with (§15.5.2).
 */
export function emitCoroutineStart(builder: IrFunctionBuilder): void {
  builder.emitGenStart(
    builder.emitCall(irIntrinsicFuncRef("js.object.create-null"), [], irVal({ kind: "externref" }))!,
  );
}

/**
 * Run `bind`, the parameter binding of `fn`'s entry. (#8421) No `await` can suspend it, so an async function's runs before
 * its coroutine starts, but its throw rejects the function's promise (§15.8.4, §15.9.3) instead of leaving the call; a
 * generator's, sync or async, does leave it (§15.5.2, §15.6.2), as any other function's does.
 */
export function bindFrameEntry(fn: ts.Node, builder: IrFunctionBuilder, bind: () => void): void {
  if (!asyncEntryCanThrow(fn)) {
    bind();
    return;
  }
  const payloadSlot = builder.declareSlot("__entry_error", { kind: "externref" });
  const body = builder.collectBodyInstrs(bind);
  const caught = builder.collectBodyInstrs(() => {
    const error = builder.emitSlotReadAs(payloadSlot, irDynamic());
    builder.emitEarlyReturn(builder.emitCall(irRuntimeFuncRef(IR_DYN_ASYNC_REJECTED), [error], irDynamic()));
  });
  builder.emitTry({ body, catchClause: { payloadSlot, body: caught } });
}

/** Capture at invocation, never at next(). The body has its own SSA
 * namespace, so neither the original value IDs nor mutable slots can cross. */
function generatorArguments(cx: GeneratorClosureContext) {
  // (#8900) An arguments object is an entry binding: only a frame that has none is transferred.
  const frame = cx.argumentsFrame?.vector === undefined ? cx.argumentsFrame : undefined;
  const indexed = frame?.indexed;
  const values = frame ? [entryCount(frame)] : [];
  if (indexed) values.push(...indexed.incoming, ...indexed.extras.values());
  function restore(received: readonly IrValueId[]): ArgumentsFrame | undefined {
    const count = received[0];
    if (count === undefined) return;
    if (!indexed) return { count };
    const end = 1 + indexed.incoming.length;
    const extras = new Map<number, IrValueId>();
    for (const key of indexed.extras.keys()) extras.set(key, received[end + extras.size]!);
    return {
      count,
      indexed: {
        owner: indexed.owner,
        unmapped: indexed.unmapped,
        incoming: received.slice(1, end),
        extras,
        slots: new Map(),
      },
    };
  }
  return { values, restore };
}

/** (#8124, #8364) A class generator or async method's leading parameter, its function object (`leadingFunctionObject`). */
export function leadingFunctionObject(fn: ts.Node, builder: IrFunctionBuilder): IrValueId | undefined {
  return isClassFrameMethod(fn) ? builder.addParam("__function", irDynamic()) : undefined;
}
