// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7106 S1e, #7562) What the lowering does with a function's own arguments object, by the one scope-correct answer
// of `ownArgumentsObjectUse` / `argumentsObjectOwner` (`analysis/ast-scope.ts`): it builds `arguments.length` reads
// from the entry count and indexed reads from the supplied parameter values or mapped bindings.

import { ts } from "../ts-api.js";
import {
  argumentsLengthReceiver,
  argumentsObjectOwner,
  literalArgumentIndex,
  argumentsUsePlan,
  ownArgumentsObjectUse,
} from "./analysis/ast-scope.js";
import { irDynamic, irVal, type IrValueId } from "./nodes.js";
import { irBool } from "./boolean-brand.js";
import type { AstToIrOptions } from "./from-ast.js";
import type { IrFunctionBuilder } from "./builder.js";
import { IR_CLOSURE_ARGUMENT_EXTRA } from "./core/closure-invocation-callables.js";
import { irIntrinsicFuncRef } from "./core/callable-bindings.js";
import { OBJECT_PROTOTYPE_ID, realmIntrinsicSelector } from "./program/builtin-prototype-keys.js";
import { demoteToLegacy } from "./outcomes.js";

/** Per-invocation storage for a written index independent of its parameter (strict or originally omitted). */
interface MutablePosition {
  readonly value: number;
  readonly state: number;
}
export interface ArgumentsFrame {
  count?: IrValueId;
  readonly indexed?: {
    owner: ts.FunctionDeclaration;
    incoming: readonly IrValueId[];
    extras: ReadonlyMap<number, IrValueId>;
    strict: boolean;
    slots: ReadonlyMap<number, MutablePosition>;
  };
}

export function functionArgumentsFrame(
  fn: ts.FunctionLikeDeclaration,
  incoming: readonly IrValueId[],
  options: Pick<AstToIrOptions, "unselected" | "functionCodeStrict" | "resolver">,
  builder: IrFunctionBuilder,
): ArgumentsFrame | undefined {
  if (!ts.isFunctionDeclaration(fn)) return undefined;
  const { use, writes, deletes, extras } = argumentsUsePlan(fn);
  if (use === "indexed" && options.unselected && options.functionCodeStrict !== undefined) {
    const slots = new Map<number, MutablePosition>();
    for (const i of new Set([...writes, ...deletes])) {
      const storage = options.resolver?.resolveDynamic?.();
      if (!storage) demoteToLegacy("param-shape-rejected", "indexed arguments mutation needs dynamic local storage");
      slots.set(i, {
        value: builder.declareSlot(`arguments[${i}]`, storage),
        state: builder.declareSlot(`arguments[${i}] state`, { kind: "i32" }),
      });
    }
    const extraValues = new Map<number, IrValueId>();
    for (const index of extras) {
      const offset = positionState(builder, (index - incoming.length) | 0);
      extraValues.set(index, builder.emitCall(irIntrinsicFuncRef(IR_CLOSURE_ARGUMENT_EXTRA), [offset], irDynamic())!);
    }
    return { indexed: { owner: fn, incoming, extras: extraValues, strict: options.functionCodeStrict, slots } };
  }
  return use === "none" ? undefined : {};
}

/**
 * The value of `expr` when it reads `arguments.length` of an arguments object: `entry`, the count the reading
 * function took at entry. `undefined` when `expr` reads no arguments object (a property of anything else, or of a
 * declared binding named `arguments`).
 */
export function argumentsLengthRead(
  expr: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  entry: IrValueId | undefined,
  funcName: string,
): IrValueId | undefined {
  const receiver = argumentsLengthReceiver(expr);
  const owner = receiver && argumentsObjectOwner(receiver);
  if (owner === undefined) return undefined;
  const use = ownArgumentsObjectUse(owner);
  if (entry === undefined || (use !== "length" && use !== "indexed"))
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: arguments.length outside its function's entry prologue (${funcName})`,
    );
  return entry;
}

/** A body needing a materialized arguments object stays on the Prepared run-time abort path. */
export function refuseArgumentsObjectUse(fn: ts.SignatureDeclaration, unselected: true | undefined, funcName: string) {
  if (unselected && ownArgumentsObjectUse(fn) === "other")
    demoteToLegacy("body-shape-rejected", `ir/from-ast: arguments object beyond arguments.length (${funcName})`);
}

// Wasm locals start at zero, so an untouched position needs no initialization.
const initial = 0;
const stored = 1;
const deleted = 2;

function positionState(builder: IrFunctionBuilder, state: number): IrValueId {
  return builder.emitConst({ kind: "i32", value: state }, irVal({ kind: "i32" }));
}

function checkedMissingArgument(builder: IrFunctionBuilder, index: number, absent: () => IrValueId): IrValueId {
  const selector = builder.emitConst(
    { kind: "i32", value: realmIntrinsicSelector(OBJECT_PROTOTYPE_ID) },
    irVal({ kind: "i32" }),
  );
  const proto = builder.emitCall(irIntrinsicFuncRef("js.object.intrinsic"), [selector], irVal({ kind: "externref" }))!;
  const key = builder.emitCoerceToExternref(builder.emitBox(builder.emitStringConst(String(index)), irDynamic()));
  const inherited = builder.emitCall(irIntrinsicFuncRef("js.object.has"), [proto, key], irBool())!;
  return builder.emitIfElseValue(
    inherited,
    () => builder.emitBox(builder.emitIntrinsic("js.value.unsupported", []), irDynamic()),
    absent,
    irDynamic(),
  );
}

/** A literal position whose receiver belongs to this invocation's indexed plan. */
export function plannedArgumentIndex(expr: ts.ElementAccessExpression, frame: ArgumentsFrame | undefined) {
  const owner = frame?.indexed?.owner;
  if (!owner || !ts.isIdentifier(expr.expression) || argumentsObjectOwner(expr.expression) !== owner) return undefined;
  return literalArgumentIndex(expr, owner);
}

/** Strict arguments preserve the incoming value. Sloppy simple parameters share their current binding. */
export function indexedArgumentAccess(
  expr: ts.ElementAccessExpression,
  scope: {
    readonly argumentsFrame?: ArgumentsFrame;
    readonly builder: IrFunctionBuilder;
    readonly checker?: ts.TypeChecker;
    readonly funcName: string;
  },
  parameter: (id: ts.Identifier, value?: IrValueId) => IrValueId,
  operation?: "delete" | (() => IrValueId),
): IrValueId | undefined {
  const { argumentsFrame: frame, builder, checker, funcName } = scope;
  if (operation === undefined) {
    const length = argumentsLengthRead(expr, frame?.count, funcName);
    if (length !== undefined) return length;
  }
  const args = frame?.indexed;
  if (!args) return undefined;
  const index = plannedArgumentIndex(expr, frame);
  if (index === undefined) return undefined;
  const slot = args.slots.get(index);
  if (operation !== undefined && !slot)
    demoteToLegacy("body-shape-rejected", "indexed mutation without a writable arguments position");
  if (operation === "delete") {
    builder.emitSlotWrite(slot!.state, positionState(builder, deleted));
    return builder.emitConst({ kind: "i32", value: 1 }, irBool());
  }

  const entry = args.incoming[index] ?? args.extras.get(index);
  if (entry === undefined || frame.count === undefined || builder.typeOf(entry).kind !== "dynamic")
    demoteToLegacy("body-shape-rejected", "indexed argument requires a dynamic parameter and its entry count");
  const rhs = operation?.();
  const detached = (read: () => IrValueId) => {
    if (rhs === undefined) return read();
    builder.emitSlotWrite(slot!.value, rhs);
    builder.emitSlotWrite(slot!.state, positionState(builder, stored));
    return rhs;
  };
  const missing = () => checkedMissingArgument(builder, index, () => detached(() => builder.emitDynUndefined()));
  const fromEntry = () => {
    const offset = builder.emitConst({ kind: "f64", value: index }, irVal({ kind: "f64" }));
    const supplied = builder.emitBinary("f64.gt", frame.count!, offset, irBool());
    return builder.emitIfElseValue(
      supplied,
      () => {
        if (args.strict || index >= args.incoming.length) return detached(() => entry);
        const name = args.owner.parameters[index]!.name as ts.Identifier;
        const symbol = checker?.getSymbolAtLocation(name);
        if (!symbol || checker?.resolveName(name.text, expr, ts.SymbolFlags.Value, false) !== symbol)
          demoteToLegacy("body-shape-rejected", "mapped arguments index needs the original parameter binding");
        return parameter(name, rhs);
      },
      missing,
      irDynamic(),
    );
  };
  if (!slot) return fromEntry();
  const state = builder.emitSlotRead(slot.state);
  return builder.emitIfElseValue(
    builder.emitBinary("i32.eq", state, positionState(builder, initial), irBool()),
    fromEntry,
    () =>
      builder.emitIfElseValue(
        builder.emitBinary("i32.eq", state, positionState(builder, deleted), irBool()),
        missing,
        () => detached(() => builder.emitSlotReadAs(slot.value, irDynamic())),
        irDynamic(),
      ),
    irDynamic(),
  );
}
