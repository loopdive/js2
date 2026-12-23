// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Which built-in methods a Prepared program's source names, and which of them it may read as values (`programObjects`).
import { ts } from "../../ts-api.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import {
  STRING_FROM_CHAR_CODE,
  isNativeNumberDecimalFormatMethod,
} from "../../runtime/contracts/native-realm-catalog.js";
import { everyYieldedValue } from "../analysis/carrier-expression.js";
import {
  PROTOTYPE_METHOD_NAMES,
  VALUE_BUILTIN_NAMES,
  familiesOfMethodValue,
  type RealmFamily,
} from "../program/builtin-prototype-keys.js";

/** (#8157) The read whose descriptor can hold an accessor's getter, on `Object` and on `Reflect`. */
export const DESCRIPTOR_READ = "getOwnPropertyDescriptor";

/** A direct member call or definition does not take the method as a value. */
const isCalledOrDefinedMember = (node: ts.Node): boolean => {
  const access = node.parent;
  if (ts.isPropertyAssignment(access) || ts.isMethodDeclaration(access)) return access.name === node;
  if (!ts.isPropertyAccessExpression(access) || access.name !== node) return false;
  const site = access.parent;
  return (
    (ts.isCallExpression(site) && site.expression === access) ||
    (ts.isBinaryExpression(site) && site.left === access && site.operatorToken.kind === ts.SyntaxKind.EqualsToken)
  );
};

/** The `"valueOf"` literals of a presence test (`"valueOf" in o`) that can ask for no other key. */
function valueOfPresenceTest(node: ts.Node): readonly ts.Node[] | undefined {
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.InKeyword) return undefined;
  const keys: ts.Node[] = [];
  const known = everyYieldedValue(node.left, (operand) => {
    const key = skipOuterExpressions(operand);
    if (!ts.isStringLiteralLike(key) || key.text !== "valueOf") return false;
    keys.push(key);
    return true;
  });
  return known ? keys : undefined;
}

/**
 * A function name takes no method value. Keep the existing spelling-based
 * reservation when a computed or reflective read can recover the same method.
 * Defer the decision until all files and their realm families are known.
 */
export function methodNameSurvey() {
  const prototypeMethodNames = new Set<string>();
  const reads = new Set<string>();
  const bindings = new Set<string>();
  const presenceKeys = new Set<ts.Node>();
  let reflective = false;
  let namesFromCharCode = false;
  return {
    prototypeMethodNames,
    /** Whether `node` is a presence test of `valueOf` alone, whose key reads no method. */
    notePresenceTest(node: ts.Node): boolean {
      const keys = valueOfPresenceTest(node);
      keys?.forEach((key) => presenceKeys.add(key));
      return keys !== undefined;
    },
    note(node: ts.Identifier | ts.StringLiteralLike) {
      const { text, parent } = node;
      if (PROTOTYPE_METHOD_NAMES.has(text) || isNativeNumberDecimalFormatMethod(text)) prototypeMethodNames.add(text);
      namesFromCharCode ||= text === STRING_FROM_CHAR_CODE;
      if (presenceKeys.has(node)) return;
      reflective ||= text === "Reflect" || text === DESCRIPTOR_READ || text === "getOwnPropertyDescriptors";
      if (!VALUE_BUILTIN_NAMES.has(text) || isCalledOrDefinedMember(node)) return;
      if ((ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent)) && parent.name === node)
        bindings.add(text);
      else reads.add(text);
    },
    reserve(values: Set<string>, families: ReadonlySet<RealmFamily>, indirect: boolean, readsString: boolean) {
      if (indirect || reflective) for (const name of bindings) reads.add(name);
      for (const name of reads) {
        const owners = familiesOfMethodValue(name);
        if (owners.length === 0 || owners.some((family) => families.has(family))) values.add(name);
      }
      if (readsString && namesFromCharCode) values.add(STRING_FROM_CHAR_CODE);
    },
  };
}
