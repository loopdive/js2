// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8844) `import.meta` (§13.3.12.1): a module's one ordinary object without a prototype. The module-init makes it before
 * the module's first statement and keeps it in the module's `*import.meta*` home. A program compiled ahead of time has no
 * file or URL of its own (HostGetImportMetaProperties adds nothing), so a read of a member Node defines is refused.
 */
import { ts } from "../../ts-api.js";
import type { ModuleBindingGlobal } from "../ast-lowering-plans.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { isImportMeta } from "./module-state-homes.js";

const HOST_MEMBERS: ReadonlySet<string> = new Set(["url", "dirname", "filename", "resolve", "main"]);

/** The name of the member Node's host defines that `meta` is read for. */
export function hostImportMetaMember(meta: ts.MetaProperty): string | undefined {
  const access = meta.parent;
  const name =
    ts.isPropertyAccessExpression(access) && access.expression === meta
      ? access.name.text
      : ts.isElementAccessExpression(access) && ts.isStringLiteralLike(access.argumentExpression)
        ? access.argumentExpression.text
        : undefined;
  return name !== undefined && HOST_MEMBERS.has(name) ? name : undefined;
}

/** Make the module's object and store it in `home`. */
export function emitImportMeta(builder: IrFunctionBuilder, home: ModuleBindingGlobal): void {
  const object = builder.emitCall(irIntrinsicFuncRef("js.object.create-null"), [], irVal({ kind: "externref" }))!;
  builder.emitGlobalSet(home.globalRef, builder.emitBox(object, irDynamic()));
}

/** The value of `expr` where it is an `import.meta`, of the module whose object's home `homeOf` answers. */
export function lowerImportMeta(
  expr: ts.Expression,
  builder: IrFunctionBuilder,
  homeOf: (() => ModuleBindingGlobal | undefined) | undefined,
): IrValueId | undefined {
  const home = isImportMeta(expr) ? homeOf?.() : undefined;
  return home && builder.emitGlobalGet(home.globalRef, home.type);
}
