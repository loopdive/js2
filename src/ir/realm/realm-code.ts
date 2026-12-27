// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9218) The function of the texts a program gives other realms, which stands at the end of the Script
 * (`realm-code-text.ts`), as the IR finds it.
 */
import { ts } from "../../ts-api.js";
import { irUnitFuncRef } from "../core/callable-bindings.js";
import type { IrFuncRef } from "../core/nodes.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";
import { VM_FILE } from "../../shared/contracts/node-library-files.js";

/** The function of the texts, at the end of the Script. */
export const REALM_CODE = "__js2wasm_realm_code";

/** Whether `node` is the function of the texts. */
export const isRealmCode = (node: ts.Node | undefined): node is ts.FunctionDeclaration =>
  node !== undefined && ts.isFunctionDeclaration(node) && node.name?.text === REALM_CODE;

/** The runtime calls this declaration without a call in the source program. */
export function realmCodeDeclaration(
  entry: ts.SourceFile,
  sources: readonly ts.SourceFile[],
): ts.FunctionDeclaration | undefined {
  const holder = sources.find((source) => source.fileName === VM_FILE) ?? entry;
  const last = holder.statements.at(-1);
  return isRealmCode(last) ? last : undefined;
}

/** That function as a call's target, at the end of the entry or the private vm module. */
export function realmCodeOf(
  {
    unitIdByDeclaration,
    terminalByUnitId,
  }: Pick<IrPlanningIdentityContext, "unitIdByDeclaration" | "terminalByUnitId">,
  entry: ts.SourceFile,
  sources: readonly ts.SourceFile[],
): IrFuncRef | undefined {
  const last = realmCodeDeclaration(entry, sources);
  if (!last) return undefined;
  const unitId = unitIdByDeclaration.get(last)!;
  return irUnitFuncRef({ unitId, name: terminalByUnitId.get(unitId)!.displayName });
}
