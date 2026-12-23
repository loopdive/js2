// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8844) Evaluate() of a module some `import()` can reach (§16.2.1.6.1.3): once, whoever asks. The module's
 * `*evaluation*` home holds the state: its flag says how far the evaluation is, its value the error it failed with. The
 * module-init is the evaluation: called again it returns, also while the module still runs, or throws the same error.
 */
import type { ModuleBindingGlobal } from "../ast-lowering-plans.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrUnitId } from "../identity.js";
import { irDynamic, irVal, type IrFuncRef, type IrGlobalRef, type IrValueId } from "../nodes.js";
import type { ts } from "../../ts-api.js";
import type { DynamicImports } from "./dynamic-imports.js";

const STATE = irVal({ kind: "i32" });
const EVALUATION = Object.freeze({ unstarted: 0, started: 1, failed: 2 } as const);

/** One module's evaluation: its state's home, and the inits of the modules it imports, in the order it requests them. */
export interface ModuleEvaluation {
  readonly home: ModuleBindingGlobal;
  readonly requested: readonly IrFuncRef[];
}

/** The state flag of each module's init that may be called again: its instantiation is done where the flag is not zero. */
export function evaluationFlags(
  { evaluated }: DynamicImports,
  homes: ReadonlyMap<ts.Node, { readonly binding: ModuleBindingGlobal }>,
): ReadonlyMap<IrUnitId, IrGlobalRef> {
  const flags = [...evaluated].flatMap((module): readonly (readonly [IrUnitId, IrGlobalRef])[] => {
    const home = homes.get(module.endOfFileToken)?.binding;
    return home?.ownerUnitId && home.tdzGlobalRef ? [[home.ownerUnitId, home.tdzGlobalRef]] : [];
  });
  return new Map(flags);
}

/** Emit `evaluate`, a module's statements, as the one evaluation of the module. */
export function emitModuleEvaluation(
  builder: IrFunctionBuilder,
  { home, requested }: ModuleEvaluation,
  evaluate: () => void,
): void {
  const flag = home.tdzGlobalRef!;
  const constant = (value: number): IrValueId => builder.emitConst({ kind: "i32", value }, STATE);
  const enter = (state: keyof typeof EVALUATION): void => builder.emitGlobalSet(flag, constant(EVALUATION[state]));
  const whileIn = (state: keyof typeof EVALUATION, emit: () => void): void => {
    const cond = builder.emitBinary("i32.eq", builder.emitGlobalGet(flag, STATE), constant(EVALUATION[state]), STATE);
    builder.emitIfStmt({ cond, then: builder.collectBodyInstrs(emit), else: [] });
  };
  whileIn("failed", () => builder.emitThrow(builder.emitGlobalGet(home.globalRef, irDynamic())));
  whileIn("unstarted", () => {
    enter("started");
    const body = builder.collectBodyInstrs(() => {
      for (const init of requested) builder.emitCall(init, [], null);
      evaluate();
    });
    const payloadSlot = builder.declareSlot("__evaluation_error", { kind: "externref" });
    const caught = builder.collectBodyInstrs(() => {
      const error = builder.emitSlotReadAs(payloadSlot, irDynamic());
      enter("failed");
      builder.emitGlobalSet(home.globalRef, error);
      builder.emitThrow(error);
    });
    builder.emitTry({ body, catchClause: { payloadSlot, body: caught } });
  });
}
