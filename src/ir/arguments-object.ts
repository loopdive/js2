// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7106 S1e, #7562) What the lowering does with a function's own arguments object, by the one scope-correct answer
// of `ownArgumentsObjectUse` / `argumentsObjectOwner` (`analysis/ast-scope.ts`): it builds `arguments.length` reads
// from the entry count and indexed reads from the supplied parameter values or mapped bindings.

import { ts } from "../ts-api.js";
import {
  argumentsLengthReceiver,
  argumentsObjectOwner,
  formalArgumentIndex,
  argumentsUsePlan,
  ownArgumentsObjectUse,
} from "./analysis/ast-scope.js";
import { irDynamic, irVal, type IrValueId } from "./nodes.js";
import { irBool } from "./boolean-brand.js";
import type { AstToIrOptions } from "./from-ast.js";
import type { IrFunctionBuilder } from "./builder.js";
import { irIntrinsicFuncRef } from "./core/callable-bindings.js";
import { OBJECT_PROTOTYPE_ID, realmIntrinsicSelector } from "./program/builtin-prototype-keys.js";
import { demoteToLegacy } from "./outcomes.js";

/** Per-invocation storage for a written index independent of its parameter (strict or originally omitted). */
interface WrittenPosition {
  readonly value: number;
  readonly written: number;
}
export interface ArgumentsFrame {
  count?: IrValueId;
  readonly indexed?: {
    owner: ts.FunctionDeclaration;
    incoming: readonly IrValueId[];
    strict: boolean;
    slots: ReadonlyMap<number, WrittenPosition>;
  };
}

export function functionArgumentsFrame(
  fn: ts.FunctionLikeDeclaration,
  incoming: readonly IrValueId[],
  options: Pick<AstToIrOptions, "unselected" | "functionCodeStrict" | "resolver">,
  builder: IrFunctionBuilder,
): ArgumentsFrame | undefined {
  if (!ts.isFunctionDeclaration(fn)) return undefined;
  const { use, writes } = argumentsUsePlan(fn);
  if (use === "formal-index" && options.unselected && options.functionCodeStrict !== undefined) {
    const slots = new Map<number, WrittenPosition>();
    for (const i of writes) {
      const storage = options.resolver?.resolveDynamic?.();
      if (!storage) demoteToLegacy("param-shape-rejected", "indexed arguments write needs dynamic local storage");
      slots.set(i, {
        value: builder.declareSlot(`arguments[${i}]`, storage),
        written: builder.declareSlot(`arguments[${i}] written`, { kind: "i32" }),
      });
    }
    return { indexed: { owner: fn, incoming, strict: options.functionCodeStrict, slots } };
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
  if (entry === undefined || (use !== "length" && use !== "formal-index"))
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

/** An omitted position can acquire an own property by assignment. Inherited properties still need the arguments receiver. */
function accessArgument(
  builder: IrFunctionBuilder,
  count: IrValueId,
  index: number,
  supplied: () => IrValueId,
  absent: () => IrValueId,
  slot: WrittenPosition | undefined,
): IrValueId {
  const offset = builder.emitConst({ kind: "f64", value: index }, irVal({ kind: "f64" }));
  const present = builder.emitBinary("f64.gt", count, offset, irBool());
  return builder.emitIfElseValue(
    present,
    supplied,
    () => {
      const selector = builder.emitConst(
        { kind: "i32", value: realmIntrinsicSelector(OBJECT_PROTOTYPE_ID) },
        irVal({ kind: "i32" }),
      );
      const proto = builder.emitCall(
        irIntrinsicFuncRef("js.object.intrinsic"),
        [selector],
        irVal({ kind: "externref" }),
      )!;
      const key = builder.emitCoerceToExternref(builder.emitBox(builder.emitStringConst(String(index)), irDynamic()));
      const inherited = builder.emitCall(irIntrinsicFuncRef("js.object.has"), [proto, key], irBool())!;
      return builder.emitIfElseValue(
        slot
          ? builder.emitBinary(
              "i32.and",
              inherited,
              builder.emitUnary("i32.eqz", builder.emitSlotRead(slot.written), irBool()),
              irBool(),
            )
          : inherited,
        () => builder.emitBox(builder.emitIntrinsic("js.value.unsupported", []), irDynamic()),
        absent,
        irDynamic(),
      );
    },
    irDynamic(),
  );
}

/** Strict arguments preserve the incoming value. Sloppy simple parameters share their current binding. */
export function formalArgumentAccess(
  expr: ts.ElementAccessExpression,
  scope: {
    readonly argumentsFrame?: ArgumentsFrame;
    readonly builder: IrFunctionBuilder;
    readonly checker?: ts.TypeChecker;
    readonly funcName: string;
  },
  parameter: (id: ts.Identifier, value?: IrValueId) => IrValueId,
  evaluateRhs?: () => IrValueId,
): IrValueId | undefined {
  const { argumentsFrame: frame, builder, checker, funcName } = scope;
  if (evaluateRhs === undefined) {
    const length = argumentsLengthRead(expr, frame?.count, funcName);
    if (length !== undefined) return length;
  }
  const args = frame?.indexed;
  if (!args || !ts.isIdentifier(expr.expression) || expr.expression.text !== "arguments") return undefined;
  const index = formalArgumentIndex(expr, args.owner);
  if (index === undefined || argumentsObjectOwner(expr.expression) !== args.owner) return undefined;
  const entry = args.incoming[index]!;
  if (frame.count === undefined || builder.typeOf(entry).kind !== "dynamic")
    demoteToLegacy("body-shape-rejected", "indexed argument requires a dynamic parameter and its entry count");
  const slot = args.slots.get(index);
  const rhs = evaluateRhs?.();
  if (rhs !== undefined && !slot)
    demoteToLegacy("body-shape-rejected", "indexed store without a writable arguments position");
  const detached = (initial: () => IrValueId) => {
    if (!slot) return initial();
    if (rhs !== undefined) {
      builder.emitSlotWrite(slot.value, rhs);
      builder.emitSlotWrite(slot.written, builder.emitConst({ kind: "i32", value: 1 }, irBool()));
      return rhs;
    }
    return builder.emitIfElseValue(
      builder.emitSlotRead(slot.written),
      () => builder.emitSlotReadAs(slot.value, irDynamic()),
      initial,
      irDynamic(),
    );
  };
  return accessArgument(
    builder,
    frame.count,
    index,
    () => {
      if (args.strict) return detached(() => entry);
      const name = args.owner.parameters[index]!.name as ts.Identifier;
      const symbol = checker?.getSymbolAtLocation(name);
      if (!symbol || checker?.resolveName(name.text, expr, ts.SymbolFlags.Value, false) !== symbol)
        demoteToLegacy("body-shape-rejected", "mapped arguments index needs the original parameter binding");
      return parameter(name, rhs);
    },
    () => detached(() => builder.emitDynUndefined()),
    slot,
  );
}
