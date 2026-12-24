// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The Prepared source producer's direct-call plans: the program call graph's, and those it does not hold. The call
 * graph walks each function declaration's own body, so it plans neither a call in top-level code (the module-init) nor
 * (#7354 F1b, R7) a call inside a closure a unit creates. from-ast lowers a closure's body in its enclosing terminal
 * unit's context, so a call of a named declaration needs the same plan inside and outside the unit body.
 *
 * A receiver-reading declaration with a prepared function home uses its value.
 * The dispatcher supplies undefined for a bare name call and restores its own call state. (#8532) So does a call whose
 * arguments are counted at run time (`hasCountedArguments`); without a home its lowering refuses in the calling unit.
 */
import { isInitializerElement } from "../../shared/class-syntax.js";
import { ts } from "../../ts-api.js";
import { preparedIrProgramCallableResults } from "../program-callable-contract.js";
import { hasCountedArguments } from "../functions/counted-arguments.js";
import { someReturnedValue } from "../functions/function-returns.js";
import type { IrFunction } from "../core/nodes.js";
import { irDynamic, type IrType } from "../core/types.js";
import type { IrDirectCallSignature, IrDirectCallLoweringPlan } from "../ast-lowering-plans.js";
import { irUnitFuncRef } from "../callable-bindings.js";
import { isClassMemberDeclaration } from "../classes/class-values.js";
import { classInitializerCode, classInitializerOf } from "../classes/class-initializer-units.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import {
  makeIrIdentityImportedFunctionResolver,
  resolveNamespaceMemberFunctionTarget,
} from "../modules/imported-functions.js";
import type { ModuleExports } from "../modules/module-export-resolution.js";
import { functionLikeReferencesOwnThis } from "../../shared/body-references-own-this.js";
import { callReadsBinding } from "../modules/module-binding-script-var.js";
import { IrUnsupportedError } from "../outcomes.js";
import type { buildIrPlanningIdentityContext, IrPlanningDiagnosticOwner } from "../planning-identity.js";
import type { IrModuleInitPlan } from "../program/startup.js";
import type { buildIrProgramCallableBindingGraph } from "./program-callable-bindings.js";
import type { ProgramDynamicContracts } from "../dynamic/source-dynamic-contracts.js";
import { newTargetContract } from "../functions/this-binding.js";
import { onPreparedDynamicLane } from "../functions/function-object-lowering.js";

export function sourceCallSignature(
  declaration: ts.FunctionDeclaration,
  params: readonly IrType[],
  bodyResult: IrType | null,
  funcKind: NonNullable<IrFunction["funcKind"]>,
  resolver: ProgramDynamicContracts["resolver"],
): IrDirectCallSignature {
  // (#7874) A generator call answers its generator object, a dynamic value, whatever the body returns.
  const returnType =
    funcKind === "generator"
      ? irDynamic()
      : (preparedIrProgramCallableResults({ funcKind, resultTypes: bodyResult ? [bodyResult] : [] })[0] ?? null);
  const newTarget = newTargetContract(declaration, onPreparedDynamicLane(resolver));
  if (
    returnType === null &&
    resolver.createsFunctionObjects?.() &&
    funcKind === "regular" &&
    declaration.body &&
    !someReturnedValue(declaration.body, () => true)
  )
    return { params, returnType, returnsImplicitUndefined: true, ...newTarget };
  return { params, returnType, ...newTarget };
}

function unsupported(detail: string): never {
  throw new IrUnsupportedError("type-resolution-unsupported", "build", detail);
}

/**
 * Every direct call of the program: the call graph's `uses`, then every call of a top-level function by name in
 * top-level code, in the closures of every unit and (#7840) in a class member's body, under the terminal unit that
 * lowers it (`diagnostic.active` names the unit being planned).
 */
export function prepareSourceDirectCalls(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  moduleExports: ModuleExports,
  identity: ReturnType<typeof buildIrPlanningIdentityContext>,
  moduleInitStatements: ReadonlyMap<ts.SourceFile, readonly ts.Statement[]>,
  startup: readonly IrModuleInitPlan[],
  signatures: ReadonlyMap<IrUnitId, IrDirectCallSignature>,
  uses: ReturnType<typeof buildIrProgramCallableBindingGraph>["uses"],
  contracts: Pick<ProgramDynamicContracts, "codeStrictness" | "declarationValues">,
  diagnostic: IrPlanningDiagnosticOwner,
): ReadonlyMap<ts.CallExpression, IrDirectCallLoweringPlan> {
  const directCalls = new Map<ts.CallExpression, IrDirectCallLoweringPlan>();
  const { codeStrictness } = contracts;
  const declarationValues = new Set(contracts.declarationValues);
  const requiresBindingCall = (unitId: IrUnitId, call: ts.CallExpression): boolean => {
    const declaration = identity.declarationByUnitId.get(unitId);
    return (
      declaration !== undefined &&
      ts.isFunctionDeclaration(declaration) &&
      declaration.name !== undefined &&
      (callReadsBinding(checker, declaration) ||
        (declarationValues.has(declaration) &&
          (codeStrictness(declaration).ambientThisStrict !== undefined ||
            (ts.isIdentifier(call.expression) && !hasCountedArguments(call)))))
    );
  };
  for (const use of uses) {
    if (requiresBindingCall(use.targetUnitId, use.node)) continue;
    diagnostic.active = use.ownerUnitId;
    const signature = signatures.get(use.targetUnitId);
    const target = identity.terminalByUnitId.get(use.targetUnitId);
    if (!signature || !target) unsupported(`direct call ${use.bindingId} has no complete target contract`);
    directCalls.set(use.node, {
      ownerUnitId: use.ownerUnitId,
      target: irUnitFuncRef({ unitId: use.targetUnitId, name: target.displayName }),
      signature,
    });
  }
  const callableResolver = makeIrIdentityImportedFunctionResolver(checker, sourceFiles, identity);
  const plan = (ownerUnitId: IrUnitId, call: ts.CallExpression): void => {
    if (directCalls.has(call) || call.questionDotToken) return;
    const callee = call.expression;
    const target = ts.isIdentifier(callee)
      ? (callableResolver.resolveImportedFunctionTarget(callee) ??
        callableResolver.resolveTopLevelFunctionValueTarget(callee))
      : ts.isPropertyAccessExpression(callee)
        ? resolveNamespaceMemberFunctionTarget(moduleExports, identity, callee)
        : undefined;
    if (!target || requiresBindingCall(target.targetUnitId, call)) return;
    const signature = signatures.get(target.targetUnitId);
    if (!signature) unsupported(`startup call ${target.targetUnitId} has no complete declared contract`);
    directCalls.set(call, {
      ownerUnitId,
      target: irUnitFuncRef({ unitId: target.targetUnitId, name: target.targetName }),
      signature,
    });
  };
  /** `inClosure`: the node lies in a closure of the unit, whose calls the call graph does not plan. */
  const visit = (ownerUnitId: IrUnitId, node: ts.Node, inClosure: boolean): void => {
    if (ts.isFunctionDeclaration(node) && node.parent.kind === ts.SyntaxKind.SourceFile) return;
    // (#7961) The code of a class element that another terminal unit runs, a member (its own), (#8336) a field's
    // initializer or (#8760) a static block, is planned under that unit (below), not the code its class is defined in;
    // (#8159) its computed key is that code's, which evaluates it.
    if (isClassMemberDeclaration(node) || isInitializerElement(node)) {
      const codeUnitId = identity.unitIdByDeclaration.get(node);
      const owner = codeUnitId && identity.unitByUnitId.get(codeUnitId)!.terminalOwnerId;
      if (owner && owner !== ownerUnitId) {
        if (node.name && ts.isComputedPropertyName(node.name)) visit(ownerUnitId, node.name, inClosure);
        return;
      }
    }
    const closure = inClosure || ts.isFunctionLike(node);
    if (closure && ts.isCallExpression(node)) plan(ownerUnitId, node);
    ts.forEachChild(node, (child) => visit(ownerUnitId, child, closure));
  };
  for (const startupPlan of startup) {
    if (!startupPlan.unitId) continue;
    diagnostic.active = startupPlan.unitId;
    const source = identity.sourceFileBySourceId.get(startupPlan.sourceId)!;
    for (const statement of moduleInitStatements.get(source) ?? []) visit(startupPlan.unitId, statement, true);
  }
  for (const unit of identity.inventory.terminalUnits) {
    const declaration = identity.declarationByUnitId.get(unit.id);
    const initializer = classInitializerOf(identity, unit);
    if (initializer) {
      diagnostic.active = unit.id;
      for (const code of classInitializerCode(initializer)) visit(unit.id, code, true);
      continue;
    }
    // (#7840) The call graph plans no call in a class member's body: every call by name there is planned here.
    const member = isClassMemberDeclaration(declaration);
    if (unit.kind === "module-init" || !declaration || !(ts.isFunctionDeclaration(declaration) || member)) continue;
    diagnostic.active = unit.id;
    ts.forEachChild(declaration, (child) => {
      if (!member || child !== declaration.name) visit(unit.id, child, member);
    });
  }
  for (const [call, { ownerUnitId, target }] of directCalls) {
    const declaration = calledDeclaration(identity, target);
    if (!declaration) continue;
    diagnostic.active = ownerUnitId;
    // (#8093) `ns.f()` binds `this` to the namespace object (§13.3.6.1 EvaluateCall), which a direct call has not.
    if (ts.isPropertyAccessExpression(call.expression) && functionLikeReferencesOwnThis(declaration))
      unsupported(`a namespace member call of ${target.name} passes no namespace object as its 'this'`);
  }
  return directCalls;
}

/** The function declaration of the program that a direct call's `target` is, if it is one. */
function calledDeclaration(
  identity: ReturnType<typeof buildIrPlanningIdentityContext>,
  { binding }: IrDirectCallLoweringPlan["target"],
): ts.FunctionDeclaration | undefined {
  const declaration = binding.kind === "unit" ? identity.declarationByUnitId.get(binding.unitId) : undefined;
  return declaration && ts.isFunctionDeclaration(declaration) ? declaration : undefined;
}

/**
 * (#8855) The functions that a direct call reaches and that bind their own `this`: the call installs no receiver, so
 * their bodies are not lowered. No other call reaches one (`requiresBindingCall`).
 */
export function receiverlessFunctions(
  identity: ReturnType<typeof buildIrPlanningIdentityContext>,
  directCalls: ReadonlyMap<ts.CallExpression, IrDirectCallLoweringPlan>,
  { codeStrictness }: Pick<ProgramDynamicContracts, "codeStrictness">,
): ReadonlySet<ts.Node> {
  const called = [...directCalls.values()].flatMap(({ target }) => calledDeclaration(identity, target) ?? []);
  return new Set(called.filter((node) => codeStrictness(node).ambientThisStrict !== undefined));
}
