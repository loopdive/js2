// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369, #8624) Whether a built-in prototype and `Object.prototype` above it keep what the realm gave them, for the
 * whole program. `Array`: no index property a missing element would read, no accessor an element store would call, no
 * other `push`. `String`: every method of a string is the realm's. `Object` belongs to it because a getter there that
 * is read off `String.prototype` sees that prototype as `this`.
 *
 * A prototype is changed through a value that is it. A strict comparison never hands its operands on.
 * Other uses can hand one out by naming it
 * (`sourceMayPatchPrototype`), through a reflective name (`x.constructor`, `x.__proto__`, `Reflect`), through the
 * global object, from code no source holds, or by a computed read whose key evaluates to such a name. The last is
 * asked of every computed read: its key's values are known and name none, or a numeric key or a truth test rules out escape. Every use
 * of the constructor is one that hands it to no code of the program: a member read off it is a static of the realm that
 * the program does not write, since any other one, called there or as a getter, sees the constructor as its `this`.
 *
 * The value bridge does not count (#9216). It reads any key and stores under any key, but its driver names only the own
 * keys of a value and a few members that lead to no prototype (`length`, `message`), and it stores only in objects it has
 * just made. So it changes no prototype and hands none out that the program does not. Nor does a library with a stored
 * proof of that count (#10137): its text defines globals, which the questions below take for more.
 */
import {
  mayReadGlobalBindingWriter,
  sourceConstructorMembers,
  sourceNamesIterationRoute,
  sourceOnlyReadsMember,
  sourcePrototypeRoutes,
  sourceRunsDynamicCode,
  sourceWritesMemberNamed,
} from "../../shared/intrinsic-prototype-writes.js";
import {
  ARRAY_STATICS,
  NATIVE_STRING_STATICS,
  OBJECT_STATIC_NAMES,
} from "../../runtime/contracts/native-realm-catalog.js";
import { isValueBridgeFile } from "../../shared/contracts/value-bridge-abi.js";
import { ts } from "../../ts-api.js";
import { outermostParenthesized } from "../../shared/binding-writes.js";
import { localVarStores } from "../analysis/ast-scope.js";
import { asksOnlyTruth, isStrictEqualityOperand } from "../analysis/condition-position.js";
import { keyValues } from "../objects/key-values.js";
import { isCompiledAhead, leavesBuiltIns, ownSources, sourcesOfLibraries } from "../realm-library/program-parts.js";
import { makesRealms } from "./realm-entry.js";
import { computedReadKey } from "./realm-member-writes.js";

/** The constructors whose prototypes matter, with their statics. A method of `Function.prototype` sees each as `this`. */
const REALM_STATICS: Readonly<Record<"Array" | "Function" | "Object" | "String", readonly string[]>> = {
  Array: ARRAY_STATICS,
  Function: [],
  Object: OBJECT_STATIC_NAMES,
  String: NATIVE_STRING_STATICS,
};

/** A var starts as undefined. Neither it nor a numeric store can name a reflective property.
 * A destructuring store can read an inherited property or use a custom iterator. */
function hasOnlyNumericStores(key: ts.Expression): boolean {
  return (
    ts.isIdentifier(key) &&
    localVarStores(key)?.every(({ node, write }) => {
      if (write?.kind === "numeric") return true;
      if (write?.kind !== "value" || !ts.isNumericLiteral(write.expr)) return false;
      return ts.isVariableDeclaration(node)
        ? node.name === write.target
        : ts.isBinaryExpression(node) && node.left === write.target;
    }) === true
  );
}

/** A prototype, constructor or writer is truthy. On the left of && it can never be the value passed on.
 * The computed read, its key and any getter still run. Only the result's route to the rest of the program ends here. */
function onlyTestsMember(key: ts.Expression): boolean {
  const read = key.parent;
  if (!ts.isElementAccessExpression(read) || read.argumentExpression !== key) return false;
  const use = outermostParenthesized(read);
  const parent = use.parent;
  return (
    asksOnlyTruth(use) ||
    (ts.isBinaryExpression(parent) &&
      parent.left === use &&
      parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
  );
}

export const prototypesArePristine = (...program: Parameters<typeof prototypeRoutes>): boolean =>
  prototypeRoutes(...program).length === 0;

/** (#9864) The places of the program for which the prototype of `intrinsic` may not be what the realm gave it. */
export function prototypeRoutes(
  intrinsic: "Array" | "String",
  sourceFiles: readonly ts.SourceFile[],
  isNumber: (key: ts.Expression) => boolean,
): readonly ts.Node[] {
  const programFiles = sourceFiles.filter((file) => !isValueBridgeFile(file.fileName) && !leavesBuiltIns(file));
  const readsPrototype = (key: ts.Expression): boolean => {
    if (onlyTestsMember(key)) return false;
    const values = keyValues(key);
    return values === undefined
      ? !isNumber(key) && !hasOnlyNumericStores(key)
      : [...values].some(
          (value) =>
            typeof value === "string" && (mayReadGlobalBindingWriter(value) || Object.hasOwn(REALM_STATICS, value)),
        );
  };
  const addKeys = (node: ts.Node, places: ts.Node[]): void => {
    const key = computedReadKey(node);
    // The key and getter still run. Only the result of this read cannot escape.
    if (key && !(ts.isElementAccessExpression(node) && isStrictEqualityOperand(node)) && readsPrototype(key))
      places.push(node);
    ts.forEachChild(node, (child) => addKeys(child, places));
  };
  const isRealmStatic = (owner: keyof typeof REALM_STATICS, member: string | undefined): boolean =>
    member !== undefined &&
    REALM_STATICS[owner].includes(member) &&
    !programFiles.some((file) => sourceWritesMemberNamed(file, member));
  const owners = [intrinsic, "Object", "Function"] as const;
  const constructorRoutes = (file: ts.SourceFile): ts.Node[] =>
    owners.flatMap((owner) =>
      [...sourceConstructorMembers(file, owner)].flatMap(([member, at]) =>
        member !== "prototype" && !isRealmStatic(owner, member) ? at : [],
      ),
    );
  return programFiles.flatMap((file) => {
    const places = [...sourcePrototypeRoutes(file, owners), ...constructorRoutes(file)];
    addKeys(file, places);
    return places;
  });
}

/** Why the program's own files change no method of a string, whatever their syntax says. */
export interface OwnCode {
  /** (#9262) The realm's built-ins are frozen before the program's own code runs. */
  readonly freezesBuiltIns?: boolean;
  /** (#10174) `ProgramObjectFacts.keepsStringMethods`: the flow follows values through computed keys and calls. */
  readonly keepsStringMethods?: boolean;
}

/** (#8624) The places where a method of a string may change. The flow does not see code that is made of a text. */
export function stringMethodRoutes(
  sourceFiles: readonly ts.SourceFile[],
  isNumber: (key: ts.Expression) => boolean,
  { freezesBuiltIns = false, keepsStringMethods = false }: OwnCode,
): readonly ts.Node[] {
  const isHarmless =
    freezesBuiltIns || (keepsStringMethods && !ownSources(sourceFiles).some((file) => sourceRunsDynamicCode(file)));
  return prototypeRoutes("String", isHarmless ? sourcesOfLibraries(sourceFiles) : sourceFiles, isNumber);
}

/**
 * (#9598) Whether every array is iterated as the realm iterates it: by index, with no `return` to call at the end. All
 * code that runs in the program must be in `sourceFiles`. The program on a library compiled ahead is not, nor is the
 * code of another realm, whose arrays may come here.
 */
export const arrayIterationIsRealms = (
  sourceFiles: readonly ts.SourceFile[],
  isNumber: (key: ts.Expression) => boolean,
): boolean =>
  !makesRealms(sourceFiles) &&
  !sourceFiles.some((file) => isCompiledAhead(file) || sourceNamesIterationRoute(file)) &&
  prototypesArePristine("Array", sourceFiles, isNumber);

/**
 * (#8624) Whether no object of the program has a member named `name` but the ones the realm made: whatever `x` is, `x.m`
 * then is a built-in or absent. It does not matter who holds the prototypes, only that no code writes under that name.
 */
export const memberIsRealms = (
  name: string,
  sourceFiles: readonly ts.SourceFile[],
  isNumber: (key: ts.Expression) => boolean,
): boolean => sourceFiles.every((file) => sourceOnlyReadsMember(file, name, isNumber) && !sourceRunsDynamicCode(file));
