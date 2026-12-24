// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9019) What the calls of a program pass for a parameter of a function, a method or a constructor. */
import type { TypeOracle } from "../../checker/oracle.js";
import { isTypePosition } from "../../shared/binding-writes.js";
import { isReceiverBindingFunction } from "../../shared/body-references-own-this.js";
import { placementOf } from "../../shared/class-syntax.js";
import { forEachChild, ts } from "../../ts-api.js";
import { argumentsAt, type CallsInSight, passedArguments } from "../functions/calls-in-sight.js";
import type { ProgramStores } from "./program-stores.js";

type Call = ts.CallExpression | ts.NewExpression;

/** Answers what the program passes for a parameter, or `undefined` where a call is not known, or passes nothing. */
export type PassedValues = (parameter: ts.ParameterDeclaration) => readonly ts.Expression[] | undefined;

export function passedValues(
  sources: readonly ts.SourceFile[],
  oracle: TypeOracle,
  stores: ProgramStores,
  functions: CallsInSight,
): PassedValues {
  const constructions = constructionsInSight(sources, oracle);
  const callsOf = (member: ts.SignatureDeclaration): readonly Call[] | undefined => {
    if (ts.isMethodDeclaration(member) && ts.isIdentifier(member.name)) return stores.callsOf(member.name.text);
    return ts.isConstructorDeclaration(member) ? constructions.get(member.parent) : undefined;
  };
  return (parameter) => {
    const fn = parameter.parent;
    if (ts.isFunctionDeclaration(fn)) return passedArguments(parameter, functions);
    // A `this` parameter takes no argument.
    const index = fn.parameters.filter(({ name }) => name.getText() !== "this").indexOf(parameter);
    const calls = callsOf(fn);
    return calls && argumentsAt(index, calls);
  };
}

/**
 * Every `new C(…)`, for the classes that the program uses for nothing else: one that is extended is a value, and one
 * whose static member reads `this` other than for a property is too.
 */
function constructionsInSight(
  sources: readonly ts.SourceFile[],
  oracle: TypeOracle,
): ReadonlyMap<ts.Node, readonly ts.NewExpression[]> {
  const found = new Map<ts.Node, ts.NewExpression[]>();
  const usedAsValues = new Set<ts.Node>();
  const visit = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node)) {
      if (!found.has(node)) found.set(node, []);
      // Another file may do anything with it, by a name of its own or through a namespace.
      if (node.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)) usedAsValues.add(node);
    }
    if (node.kind === ts.SyntaxKind.ThisKeyword && !ts.isPropertyAccessExpression(node.parent)) {
      const holder = ts.findAncestor(node, (each) => ts.isClassElement(each) || isReceiverBindingFunction(each));
      if (holder && ts.isClassElement(holder) && placementOf(holder) === "static") usedAsValues.add(holder.parent);
    }
    if (
      ts.isIdentifier(node) &&
      !isTypePosition(node) &&
      !(ts.isClassDeclaration(node.parent) && node.parent.name === node)
    ) {
      const declaration = oracle.aliasedValueDeclarationOf(node);
      if (declaration && ts.isClassDeclaration(declaration)) {
        const { parent } = node;
        if (ts.isNewExpression(parent) && parent.expression === node)
          found.set(declaration, [...(found.get(declaration) ?? []), parent]);
        else usedAsValues.add(declaration);
      }
    }
    forEachChild(node, visit);
  };
  sources.forEach((source) => visit(source));
  for (const declaration of usedAsValues) found.delete(declaration);
  return found;
}
