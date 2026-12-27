// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * Dormant source-qualified argument-edge evidence for #3521.
 *
 * This module proves one bounded transfer of a function-constructor instance
 * into one local function parameter. It deliberately does not alter the
 * propagation lattice, admit an IR owner, or provide a lowering decision.
 */

import { ts } from "../../ts-api.js";
import type { IrSourceId, IrUnitId } from "../identity.js";

export type IrFnctorConstructorDeclaration = ts.FunctionDeclaration | ts.FunctionExpression;

/** Checker-type-independent syntax; symbol identity is checked, but the parameter is not claimed as string. */
export interface IrFnctorInputConstructorSyntaxProof {
  readonly kind: "fnctor-input-constructor-syntax";
  readonly sourceId: IrSourceId;
  readonly sourceFile: ts.SourceFile;
  readonly constructorUnitId: IrUnitId;
  readonly constructorDeclaration: IrFnctorConstructorDeclaration;
  readonly parameterDeclaration: ts.ParameterDeclaration;
  readonly parameterIndex: 0;
  readonly assignmentStatement: ts.ExpressionStatement;
  readonly inputAssignment: ts.BinaryExpression;
  readonly proof: {
    readonly sameSource: true;
    readonly exactDeclarationIdentity: true;
    readonly oneRequiredParameter: true;
    readonly fixedUnconditionalInput: true;
  };
}

/** The current direct backend's exact reserved type identity. L2 replaces its positional layout assumptions. */
export interface IrFnctorPhysicalReservationProof {
  readonly kind: "fnctor-physical-reservation";
  readonly sourceId: IrSourceId;
  readonly constructorUnitId: IrUnitId;
  readonly constructorDeclaration: IrFnctorConstructorDeclaration;
  readonly constructorSite: ts.NewExpression;
  readonly reservationKey: string;
  readonly reservedTypeIdx: number;
}

/**
 * Frozen evidence retained on the structural identity plan. This is not an
 * {@link IrFnctorAdmission}: the instance crosses one certified call edge, so
 * this record intentionally has no `noEscape` assertion.
 */
export interface IrFnctorArgumentProjection {
  readonly kind: "fnctor-argument-projection";
  readonly sourceId: IrSourceId;
  readonly sourceFile: ts.SourceFile;
  readonly callerUnitId: IrUnitId;
  readonly callerDeclaration: ts.FunctionDeclaration;
  readonly directCall: ts.CallExpression;
  readonly calleeUnitId: IrUnitId;
  readonly calleeDeclaration: ts.FunctionDeclaration;
  readonly calleeParameterDeclaration: ts.ParameterDeclaration;
  readonly calleeParameterIndex: 0;
  readonly constructorUnitId: IrUnitId;
  readonly constructorDeclaration: IrFnctorConstructorDeclaration;
  readonly constructorParameterDeclaration: ts.ParameterDeclaration;
  readonly constructorParameterIndex: 0;
  readonly constructorSite: ts.NewExpression;
  readonly allocationArgument: ts.Expression;
  readonly constructorSyntax: IrFnctorInputConstructorSyntaxProof;
  readonly physicalReservation: IrFnctorPhysicalReservationProof;
  readonly logicalShape: {
    readonly fieldName: "input";
    readonly fieldType: "string";
  };
  readonly proof: {
    readonly sameSource: true;
    readonly exactIdentityJoins: true;
    readonly logicalStringArgument: true;
    readonly directConstructor: true;
    readonly directCallArgument: true;
    readonly uniqueAllocation: true;
    readonly uniqueCallEdge: true;
    readonly noAlias: true;
    readonly noAssignment: true;
    readonly noCapture: true;
    readonly noReturn: true;
    readonly noPropertyWrite: true;
    readonly noSecondUse: true;
  };
}
