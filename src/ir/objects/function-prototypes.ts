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

/** What spells the value: a function, or `Object.getPrototypeOf` of another value, which may be one. */
type Origin = "function" | "copy";

/** (#9722) The host's function that emulates `undefined` is a function too, as is what `Function` makes. */
function originOf(value: ts.Expression): Origin | undefined {
  if (memberName(value) === UNDEFINED_EMULATION) return "function";
  if (ts.isFunctionExpression(value) || ts.isArrowFunction(value) || ts.isClassExpression(value)) return "function";
  const isFunction = (object: ts.Expression) => ts.isIdentifier(object) && object.text === "Function";
  if (ts.isCallExpression(value) || ts.isNewExpression(value)) {
    const callee = skipOuterExpressions(value.expression);
    if (isFunction(callee)) return "function";
    return memberName(callee) === "getPrototypeOf" ? "copy" : undefined;
  }
  const isPrototype =
    memberName(value) === "prototype" && isFunction((value as ts.PropertyAccessExpression).expression);
  return isPrototype ? "function" : undefined;
}

/** The same of the value that a declaration gives its name. */
function declaredOrigin(node: ts.Node): Origin | undefined {
  if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) return "function";
  return ts.isVariableDeclaration(node) && node.initializer
    ? originOf(skipOuterExpressions(node.initializer))
    : undefined;
}

const isFunctionConstructor = ({ family }: RealmConstructor): boolean => family === "function";

/**
 * Reads the nodes of a program one by one, then answers. `byName` are the constructors that the program reads off the
 * global object.
 */
export function functionPrototypeSurvey(byName: readonly RealmConstructor[]) {
  const declared = { function: new Set<string>(), copy: new Set<string>() };
  const [given, givenNames] = [new Set<Origin>(), new Set<string>()];
  const mayGive = (origin: Origin): boolean =>
    given.has(origin) || [...givenNames].some((name) => declared[origin].has(name));
  let [readsPrototypes, createIsValue, reflectsNewTarget] = [false, false, false];
  let [setsLiterals, changesInstances] = [false, false];
  let functionIsValue = byName.some(isFunctionConstructor);
  return {
    /** `objectStatic` is the static of `Object` that `node` calls, `value` the realm constructor it reads as a value. */
    note(node: ts.Node, objectStatic: string | undefined, value: RealmConstructor | undefined): void {
      functionIsValue ||= value !== undefined && isFunctionConstructor(value);
      reflectsNewTarget ||= mayReflectNewTarget(node);
      const ofInstances = instancePrototype(node);
      const ofLiteral = setsLiteralPrototype(node) ? node.initializer : undefined;
      setsLiterals ||= ofLiteral !== undefined;
      changesInstances ||= ofInstances !== undefined;
      const prototype =
        objectStatic === "create" ? (node as ts.CallExpression).arguments[0] : (ofInstances ?? ofLiteral);
      if (prototype) {
        const value = skipOuterExpressions(prototype);
        const origin = originOf(value);
        if (origin) given.add(origin);
        if (ts.isIdentifier(value)) givenNames.add(value.text);
      }
      const origin = declaredOrigin(node);
      const name = origin && ts.getNameOfDeclaration(node as ts.Declaration);
      if (name && ts.isIdentifier(name)) declared[origin].add(name.text);
      const member = memberName(node);
      readsPrototypes ||= member === "getPrototypeOf";
      createIsValue ||=
        member === "create" &&
        !(ts.isCallExpression(node.parent) && node.parent.expression === node) &&
        !(ts.isExpression(node) && isStoreOnlyTarget(node));
    },
    /**
     * Bundlers call both statics by names of their own: `__create(__getProtoOf(module))`. (#9567) What
     * `Reflect.construct(F, [], Function)` makes has `Function.prototype`, which is a function, as its prototype.
     * (#9999) `mayInherit` says for a copy whether an object may have such a prototype at all.
     */
    mayLinkFunction: (mayInherit: () => boolean = () => true): boolean =>
      mayGive("function") ||
      (functionIsValue && reflectsNewTarget) ||
      ((mayGive("copy") || (createIsValue && readsPrototypes)) && mayInherit()),
    /**
     * (#9722) Whether the prototype of an object that a literal or a class makes may be a function or a proxy: only where
     * the source gives a literal one, or a class can have a parent whose `prototype` it replaced.
     */
    linksFresh: (derivedClasses: boolean): boolean => setsLiterals || (derivedClasses && changesInstances),
  };
}
