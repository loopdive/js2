// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 L0c, #7372 slice 2a) The evaluation of an Annex B block function (§B.3.2.2, §B.3.3.1 b.ii). The entry of its
 * block has bound it to a cell of the block (`hoistBlockFunctions` in from-ast).
 */
import { ts } from "../../ts-api.js";
import type { ModuleBindingGlobal } from "../ast-lowering-plans.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irDynamic } from "../nodes.js";
import type { ScopeBinding } from "../from-ast.js";
import { blockFunctionScope } from "./function-hoisting.js";
import { demoteToLegacy } from "../outcomes.js";
import { setEvalGlobalVar } from "../eval/literal-dynamic-code-lowering.js";

/** The var binding a block function of global code writes: its home, or (#8143) the global object's property. */
export type ScriptVarTarget = ModuleBindingGlobal | "property";

/**
 * Evaluating a block function declaration copies its block cell into the var binding its scope's entry recorded, by the
 * declaration's identity (a `catch (f)` parameter in between would take an identifier write); one without does nothing.
 * A function statement its block did not bind (a constructor body) refuses.
 */
export function evaluateBlockFunction(
  declaration: ts.FunctionDeclaration,
  cx: {
    readonly builder: IrFunctionBuilder;
    readonly scope: ReadonlyMap<string, ScopeBinding>;
    readonly funcName: string;
  },
): void {
  const name = declaration.name!.text;
  const binding = cx.scope.get(name);
  if (binding?.kind !== "local" || binding.blockFunction?.scope !== blockFunctionScope(declaration))
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: unsupported body statement FunctionDeclaration in ${cx.funcName}`,
    );
  const target = binding.blockFunction.varBinding;
  if (target === undefined) return;
  const value = cx.builder.emitRefCellGet(binding.value, irDynamic());
  if (target === "property") setEvalGlobalVar(cx.builder, name, value);
  else if ("globalRef" in target) cx.builder.emitGlobalSet(target.globalRef, value);
  else if (target.kind === "slot") cx.builder.emitSlotWrite(target.slotIndex, value);
  else cx.builder.emitRefCellSet(target.value, value);
}
