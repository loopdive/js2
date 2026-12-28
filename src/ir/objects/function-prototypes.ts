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

/** An object and the prototype it gets; `target`: where it exists already. */
interface GivenPrototype {
  readonly target?: ts.Expression;
  readonly value: ts.Expression;
}

/** The change `Object.setPrototypeOf(target, value)` or `target.__proto__ = value`. */
function changedPrototype(node: ts.Node): GivenPrototype | undefined {
  if (ts.isCallExpression(node) && memberName(skipOuterExpressions(node.expression)) === "setPrototypeOf") {
    const [target, value] = node.arguments;
    return target && value && { target: skipOuterExpressions(target), value };
  }
  if (!ts.isBinaryExpression(node) || !isAssignmentOperator(node.operatorToken.kind)) return undefined;
  const written = skipOuterExpressions(node.left);
  if (memberName(written) !== "__proto__") return undefined;
  const target = skipOuterExpressions((written as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression);
  return { target, value: assignedValue(node) };
}

/** An object that is no function: a literal, what a `new` makes, or a `prototype`. */
const spellsObject = (value: ts.Expression): boolean =>
  ts.isObjectLiteralExpression(value) ||
  ts.isArrayLiteralExpression(value) ||
  ts.isNewExpression(value) ||
  memberName(value) === "prototype";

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
  const declared = { function: new Set<string>(), copy: new Set<string>() };
  const objectNames = new Set<string>();
  // The names are the whole program's: a parameter's may be any value.
  const parameterNames = new Set<string>();
  const given: GivenPrototype[] = [];
  let [readsPrototypes, createIsValue, reflectsNewTarget] = [false, false, false];
  let [setsLiterals, changesInstances] = [false, false];
  let functionIsValue = byName.some(isFunctionConstructor);
  let libraryCreates = false;
  const isNamed = (value: ts.Expression, names: ReadonlySet<string>) => ts.isIdentifier(value) && names.has(value.text);
  // A function links another without the proxy carrier, so a change counts only of what is known to be no function.
  const changesObject = (target: ts.Expression) =>
    spellsObject(target) ||
    (isNamed(target, objectNames) && !isNamed(target, declared.function) && !isNamed(target, declared.copy));
  const gives = (origin: Origin, { target, value }: GivenPrototype): boolean =>
    (originOf(value) === origin || isNamed(value, declared[origin])) &&
    (!target || (changesObject(target) && ![target, value].some((operand) => isNamed(operand, parameterNames))));
  const mayGive = (origin: Origin): boolean => given.some((each) => gives(origin, each));
  return {
    /** `objectStatic` is the static of `Object` that `node` calls, `builtin` the realm constructor it reads as a value. */
    note(node: ts.Node, objectStatic: string | undefined, builtin: RealmConstructor | undefined): void {
      if (isLibrarySource(node.getSourceFile())) {
        libraryCreates ||= takesCreate(node);
        return;
      }
      createIsValue ||= takesCreate(node);
      functionIsValue ||= builtin !== undefined && isFunctionConstructor(builtin);
      reflectsNewTarget ||= mayReflectNewTarget(node);
      const ofInstances = instancePrototype(node);
      const ofLiteral = setsLiteralPrototype(node) ? node.initializer : undefined;
      setsLiterals ||= ofLiteral !== undefined;
      changesInstances ||= ofInstances !== undefined;
      const value = objectStatic === "create" ? (node as ts.CallExpression).arguments[0] : (ofInstances ?? ofLiteral);
      const change = value ? { value } : changedPrototype(node);
      if (change) given.push({ ...change, value: skipOuterExpressions(change.value) });
      const origin = declaredOrigin(node);
      const name = origin && ts.getNameOfDeclaration(node as ts.Declaration);
      if (name && ts.isIdentifier(name)) declared[origin].add(name.text);
      if (ts.isParameter(node) && ts.isIdentifier(node.name)) parameterNames.add(node.name.text);
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
        if (spellsObject(skipOuterExpressions(node.initializer))) objectNames.add(node.name.text);
      readsPrototypes ||= memberName(node) === "getPrototypeOf";
    },
    /**
     * Bundlers call both statics by names of their own: `__create(__getProtoOf(module))`. (#9567) What
     * `Reflect.construct(F, [], Function)` makes has `Function.prototype`, which is a function, as its prototype.
     * (#9999) `mayInherit` says for a copy whether an object may have such a prototype at all.
     */
    mayLinkFunction: (mayInherit: () => boolean = () => true): boolean =>
      mayGive("function") ||
      ((functionIsValue || libraryCreates) && reflectsNewTarget) ||
      ((mayGive("copy") || (createIsValue && readsPrototypes)) && mayInherit()),
    /**
     * (#9722) Whether the prototype of an object that a literal or a class makes may be a function or a proxy: only where
     * the source gives a literal one, or a class can have a parent whose `prototype` it replaced.
     */
    linksFresh: (derivedClasses: boolean): boolean => setsLiterals || (derivedClasses && changesInstances),
  };
}
