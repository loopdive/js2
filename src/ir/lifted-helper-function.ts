// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7557, #7777) A derived function of a lowering unit whose body is one call of a front-end helper symbol on its own
 * parameters, answering a dynamic value. The dynamic-value legalization writes the helper's algorithm there, so a
 * program holds that algorithm once however many sites reach it.
 */
import type { AllocSiteRegistry } from "./alloc-registry.js";
import { IrFunctionBuilder } from "./builder.js";
import { irRuntimeFuncRef, irUnitFuncRef } from "./callable-bindings.js";
import {
  allocateLiftedFunctionArtifact,
  recordLiftedUnitProvenance,
  type IrDerivedUnitProvenance,
  type IrLiftedFunctionArtifactOwner,
} from "./identity.js";
import { irDynamic, type IrClosureSignature, type IrFuncRef, type IrFunction } from "./nodes.js";

const DYNAMIC = irDynamic();

/** The slice of a lowering context a helper function is lifted into. */
export interface LiftedHelperHost extends IrLiftedFunctionArtifactOwner {
  readonly lifted: IrFunction[];
  readonly liftedUnitProvenance: IrDerivedUnitProvenance[];
  readonly allocRegistry?: AllocSiteRegistry;
}

/**
 * Lift `name`: `(...parameters) -> helper(...parameters)`, every operand and the result dynamic. With `closure` it is
 * that closure signature's function (it takes `__self` first); without, a plain function a unit calls directly.
 */
export function liftHelperFunction(
  cx: LiftedHelperHost,
  name: string,
  helper: string,
  parameters: readonly string[],
  closure?: IrClosureSignature,
): IrFuncRef {
  const identity = allocateLiftedFunctionArtifact(cx, () => name);
  recordLiftedUnitProvenance(identity, cx);
  const builder = new IrFunctionBuilder(identity, [DYNAMIC], false, cx.allocRegistry);
  if (closure) builder.addParam("__self", { kind: "closure", signature: closure });
  const args = parameters.map((parameter) => builder.addParam(parameter, DYNAMIC));
  builder.openBlock();
  const result = builder.emitCall(irRuntimeFuncRef(helper), args, DYNAMIC);
  builder.terminate({ kind: "return", values: [result!] });
  const count = parameters.length;
  cx.lifted.push(
    builder.finish(
      closure && {
        signature: closure,
        captureFieldTypes: [],
        parameters: { kind: "fixed", count, publicLength: count },
      },
    ),
  );
  return irUnitFuncRef(identity);
}
