// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Which built-in methods a Prepared program's source names, and which of them it may read as values (`programObjects`).
import { ts } from "../../ts-api.js";
import { isNonReferenceName, skipOuterExpressions } from "../../shared/binding-writes.js";
import {
  STRING_FROM_CHAR_CODE,
  STRING_RAW,
  isNativeNumberDecimalFormatMethod,
} from "../../runtime/contracts/native-realm-catalog.js";
import { ERROR_STACK } from "../../runtime/contracts/realm-error-family.js";
import { everyYieldedValue } from "../analysis/carrier-expression.js";
import {
  BUILTIN_RUNG_NAMES,
  PROTOTYPE_METHOD_NAMES,
  VALUE_BUILTIN_NAMES,
  VALUE_CONSTRUCTORS,
  familiesOfMethodValue,
  type RealmFamily,
} from "../program/builtin-prototype-keys.js";
import { readsCatchPayload } from "../bindings/catch-payload.js";
import { realmCopyCount } from "../realm/realm-entry.js";

/** (#8157) The read, on `Object` and `Reflect`, whose descriptor can hold an accessor's getter. */
export const DESCRIPTOR_READ = "getOwnPropertyDescriptor";
/** (#8651) That read for every own key, on `Object` alone. */
export const DESCRIPTORS_READ = "getOwnPropertyDescriptors";
export const isDescriptorRead = (name: string | undefined): boolean =>
  name === DESCRIPTOR_READ || name === DESCRIPTORS_READ;

/**
 * (#8686) Whether `node` names a `stack` property: a read, a write or a query of an error's reaches Error.prototype's
 * accessor. A variable of that name (`var stack = new DisposableStack()`) does so only in a `with`.
 */
const spellsErrorStack = (node: ts.Identifier | ts.StringLiteralLike): boolean =>
  node.text === ERROR_STACK &&
  (ts.isStringLiteralLike(node) ||
    ts.isShorthandPropertyAssignment(node.parent) ||
    (isNonReferenceName(node) && !ts.isVariableDeclaration(node.parent)) ||
    ts.findAncestor(node, ts.isWithStatement) !== undefined);

const CONSTRUCTOR_NAMES: ReadonlySet<string> = new Set(VALUE_CONSTRUCTORS.map(({ name }) => name));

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
export function methodNameSurvey(sourceFiles: readonly ts.SourceFile[]) {
  const prototypeMethodNames = new Set<string>();
  const superReads = new Set<string>();
  const reads = new Set<string>();
  const bindings = new Set<string>();
  const presenceKeys = new Set<ts.Node>();
  let reflective = false;
  const stringStatics = new Set<string>();
  // (#8781) Where the program makes realms, a member call or a `new` can reach another realm's built-in, which only the
  // realm's built-in caller and `new` of a value answer, and those only for a built-in they hold as a value.
  const crossRealm = sourceFiles.some((file) => realmCopyCount(file) > 0);
  return {
    prototypeMethodNames,
    /** Whether `node` is a presence test of `valueOf` alone, whose key reads no method. */
    notePresenceTest(node: ts.Node): boolean {
      const keys = valueOfPresenceTest(node);
      keys?.forEach((key) => presenceKeys.add(key));
      return keys !== undefined;
    },
    /**
     * Whether `access` reads a member of `super` in an object literal's method, off the literal's prototype: unlike a
     * member call, it passes the value it finds to another receiver. A computed key (`member` undefined) may select any
     * method of the realm's root.
     */
    noteSuperRead(
      access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
      member: string | undefined,
    ): boolean {
      if (access.expression.kind !== ts.SyntaxKind.SuperKeyword) return false;
      const owner = ts.findAncestor(access, (node) => ts.isFunctionLike(node) && !ts.isArrowFunction(node));
      if (!owner || !ts.isObjectLiteralExpression(owner.parent)) return false;
      const names =
        member === undefined ? [...BUILTIN_RUNG_NAMES.methods, ...BUILTIN_RUNG_NAMES.conversions] : [member];
      for (const name of names) {
        if (PROTOTYPE_METHOD_NAMES.has(name)) prototypeMethodNames.add(name);
        if (VALUE_BUILTIN_NAMES.has(name)) superReads.add(name);
      }
      return true;
    },
    note(node: ts.Identifier | ts.StringLiteralLike) {
      const { text, parent } = node;
      if (PROTOTYPE_METHOD_NAMES.has(text) || isNativeNumberDecimalFormatMethod(text)) prototypeMethodNames.add(text);
      if (text === STRING_RAW || text === STRING_FROM_CHAR_CODE) stringStatics.add(text);
      if (presenceKeys.has(node)) return;
      if (spellsErrorStack(node)) reads.add(text);
      reflective ||= text === "Reflect" || isDescriptorRead(text);
      const named = VALUE_BUILTIN_NAMES.has(text) || (crossRealm && CONSTRUCTOR_NAMES.has(text));
      if (!named || (!crossRealm && isCalledOrDefinedMember(node))) return;
      if ((ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent)) && parent.name === node)
        bindings.add(text);
      else reads.add(text);
    },
    reserve(values: Set<string>, families: Set<RealmFamily>, indirect: boolean, readsString: boolean) {
      // (#8686) An error whose `stack` the source names may be caught, or be the reason of a rejected promise.
      if (reads.has(ERROR_STACK) && (families.has("promise") || sourceFiles.some(readsCatchPayload)))
        families.add("error");
      if (indirect || reflective) for (const name of bindings) reads.add(name);
      for (const name of reads) {
        const owners = familiesOfMethodValue(name);
        if (owners.length === 0 || owners.some((family) => families.has(family))) values.add(name);
      }
      for (const name of superReads) values.add(name);
      if (readsString) for (const name of stringStatics) values.add(name);
    },
  };
}
