// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9007) Whether a program may make an object whose prototype is a function: it needs the proxy carrier, which links one
 * (`prototype-chain-links.ts`). The creation of one that this misses aborts by name.
 */
import {
  assignedValue,
  isAssignmentOperator,
  isStoreOnlyTarget,
  isStoreTarget,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import type { RealmConstructor } from "../program/builtin-prototype-keys.js";
import { literalFieldName } from "./literal-field-name.js";
import { setsLiteralPrototype } from "../../shared/property-key-fold.js";
import { UNDEFINED_EMULATION } from "../realm/undefined-emulation-entry.js";
import { mayReflectNewTarget } from "./new-target-survey.js";
import { isLibrarySource } from "../realm-library/program-parts.js";

/**
 * The static that `node` names as a member: `create` of `Object.create`, or of a pattern that takes it from `Object`, a
 * declaration's (`var { create: c } = Object`) or an assignment's (`({ create: ns.create } = Object)`).
 */
function memberName(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return literalFieldName(node);
  const key =
    ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)
      ? (node.propertyName ?? node.name)
      : (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && isStoreTarget(node.parent)
        ? node.name
        : undefined;
  return key && (ts.isIdentifier(key) || ts.isStringLiteral(key)) ? key.text : undefined;
}

/** The value of `F.prototype = value`, the prototype of what `new F` makes. */
function instancePrototype(node: ts.Node): ts.Expression | undefined {
  if (!ts.isBinaryExpression(node) || !isAssignmentOperator(node.operatorToken.kind)) return undefined;
  return memberName(skipOuterExpressions(node.left)) === "prototype" ? assignedValue(node) : undefined;
}

/**
 * A function, (#9722) the host's function that emulates `undefined`, or a call or `new` of
 * `Function`, `Function.prototype`, or the prototype of another value.
 */
function spellsFunction(value: ts.Expression): boolean {
  if (memberName(value) === UNDEFINED_EMULATION) return true;
  if (ts.isFunctionExpression(value) || ts.isArrowFunction(value) || ts.isClassExpression(value)) return true;
  const isFunction = (object: ts.Expression) => ts.isIdentifier(object) && object.text === "Function";
  if (ts.isCallExpression(value) || ts.isNewExpression(value)) {
    const callee = skipOuterExpressions(value.expression);
    return isFunction(callee) || memberName(callee) === "getPrototypeOf";
  }
  return memberName(value) === "prototype" && isFunction((value as ts.PropertyAccessExpression).expression);
}

/** Whether `node` reads `Object.create` as a value, to call it by a name of the program. */
const takesCreate = (node: ts.Node): boolean =>
  memberName(node) === "create" &&
  !(ts.isCallExpression(node.parent) && node.parent.expression === node) &&
  !(ts.isExpression(node) && isStoreOnlyTarget(node));

const isFunctionConstructor = ({ family }: RealmConstructor): boolean => family === "function";

/**
 * Reads the nodes of a program one by one, then answers. `byName` are the constructors that the program reads off the
 * global object. (#10091) js2's own libraries make no function a prototype by themselves: the one of Intl, which has a name
 * for `Object.create`, takes what a `Reflect.construct` of the program gives it as the newTarget's `prototype`.
 */
export function functionPrototypeSurvey(byName: readonly RealmConstructor[]) {
  const functionNames = new Set<string>();
  const givenNames = new Set<string>();
  let [givesFunction, readsPrototypes, createIsValue, reflectsNewTarget] = [false, false, false, false];
  let [setsLiterals, changesInstances] = [false, false];
  let functionIsValue = byName.some(isFunctionConstructor);
  let libraryCreates = false;
  return {
    /** `objectStatic` is the static of `Object` that `node` calls, `value` the realm constructor it reads as a value. */
    note(node: ts.Node, objectStatic: string | undefined, value: RealmConstructor | undefined): void {
      if (isLibrarySource(node.getSourceFile())) {
        libraryCreates ||= takesCreate(node);
        return;
      }
      createIsValue ||= takesCreate(node);
      functionIsValue ||= value !== undefined && isFunctionConstructor(value);
      reflectsNewTarget ||= mayReflectNewTarget(node);
      const ofInstances = instancePrototype(node);
      const ofLiteral = setsLiteralPrototype(node) ? node.initializer : undefined;
      setsLiterals ||= ofLiteral !== undefined;
      changesInstances ||= ofInstances !== undefined;
      const given = objectStatic === "create" ? (node as ts.CallExpression).arguments[0] : (ofInstances ?? ofLiteral);
      if (given) {
        const value = skipOuterExpressions(given);
        givesFunction ||= spellsFunction(value);
        if (ts.isIdentifier(value)) givenNames.add(value.text);
      }
      const isFunction =
        ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        (ts.isVariableDeclaration(node) &&
          !!node.initializer &&
          spellsFunction(skipOuterExpressions(node.initializer)));
      if (isFunction && node.name && ts.isIdentifier(node.name)) functionNames.add(node.name.text);
      readsPrototypes ||= memberName(node) === "getPrototypeOf";
    },
    /**
     * Bundlers call both statics by names of their own: `__create(__getProtoOf(module))`. (#9567) What
     * `Reflect.construct(F, [], Function)` makes has `Function.prototype`, which is a function, as its prototype.
     */
    mayLinkFunction: (): boolean =>
      givesFunction ||
      (createIsValue && readsPrototypes) ||
      ((functionIsValue || libraryCreates) && reflectsNewTarget) ||
      [...givenNames].some((name) => functionNames.has(name)),
    /**
     * (#9722) Whether the prototype of an object that a literal or a class makes may be a function or a proxy: only where
     * the source gives a literal one, or a class can have a parent whose `prototype` it replaced.
     */
    linksFresh: (derivedClasses: boolean): boolean => setsLiterals || (derivedClasses && changesInstances),
  };
}
