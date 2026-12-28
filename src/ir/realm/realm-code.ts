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
import { isLibrarySource, isRealmCodeFile } from "../realm-library/program-parts.js";
import { REALM_CODE } from "../../shared/contracts/realm-code-file.js";

/** Whether `node` is the function of the texts. */
export const isRealmCode = (node: ts.Node | undefined): node is ts.FunctionDeclaration =>
  node !== undefined && ts.isFunctionDeclaration(node) && node.name?.text === REALM_CODE;

const realmCodesIn = ({ statements }: ts.SourceFile): ts.FunctionDeclaration[] => statements.filter(isRealmCode);

/** Runtime dispatch calls this function without a call in the source program. */
export function realmCodeDeclaration(
  entry: ts.SourceFile,
  sources: readonly ts.SourceFile[],
): ts.FunctionDeclaration | undefined {
  const holder = sources.find((source) => source.fileName === VM_FILE || isRealmCodeFile(source)) ?? entry;
  const last = holder.statements.at(-1);
  return isRealmCode(last) ? last : sources.filter(isLibrarySource).flatMap(realmCodesIn)[0];
}

/**
 * That function as a call's target, at the end of the entry, the private vm module or the Script beside the modules, or
 * (#10218) in a library.
 */
export function realmCodeOf(
  {
    unitIdByDeclaration,
    terminalByUnitId,
  }: Pick<IrPlanningIdentityContext, "unitIdByDeclaration" | "terminalByUnitId">,
  entry: ts.SourceFile,
  sources: readonly ts.SourceFile[],
): IrFuncRef | undefined {
  const code = realmCodeDeclaration(entry, sources);
  if (!code) return undefined;
  const unitId = unitIdByDeclaration.get(code)!;
  return irUnitFuncRef({ unitId, name: terminalByUnitId.get(unitId)!.displayName });
}
