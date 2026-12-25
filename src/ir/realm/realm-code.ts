// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9218) The function of the texts a program gives other realms, which stands at the end of the Script
 * (`realm-code-text.ts`), as the IR finds it.
 */
import { ts } from "../../ts-api.js";
import { irUnitFuncRef } from "../core/callable-bindings.js";
import type { IrFuncRef } from "../core/nodes.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";
import { REALM_CODE } from "../program/dynamic-realm-code.js";

/** Whether `node` is the function of the texts. */
export const isRealmCode = (node: ts.Node | undefined): node is ts.FunctionDeclaration =>
  node !== undefined && ts.isFunctionDeclaration(node) && node.name?.text === REALM_CODE;

/** That function as a call's target, where it stands last in `entry`. */
export function realmCodeOf(
  {
    unitIdByDeclaration,
    terminalByUnitId,
  }: Pick<IrPlanningIdentityContext, "unitIdByDeclaration" | "terminalByUnitId">,
  entry: ts.SourceFile,
): IrFuncRef | undefined {
  const last = entry.statements.at(-1);
  if (!isRealmCode(last)) return undefined;
  const unitId = unitIdByDeclaration.get(last)!;
  return irUnitFuncRef({ unitId, name: terminalByUnitId.get(unitId)!.displayName });
}
