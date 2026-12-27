// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The reads of the members that every value inherits: the conversion methods and `constructor`. `programObjects` asks
 * which built-ins a program holds for them.
 */
import { isDeleteOperand, isStoreOnlyTarget, outermostParenthesized } from "../../shared/binding-writes.js";
import { isObservedConstructor } from "../../shared/intrinsic-prototype-writes.js";
import {
  NATIVE_WRAPPER_CONSTRUCTORS,
  type NativeWrapperConstructor,
} from "../../runtime/contracts/native-realm-catalog.js";
import { ts } from "../../ts-api.js";
import { takenPropertyName } from "../bindings/destructuring-pattern-shape.js";
import { objectPrototypeConversion, type RealmFamily } from "../program/builtin-prototype-keys.js";
import { isSuperProperty } from "./super-syntax.js";

export type MemberAccess = ts.PropertyAccessExpression | ts.ElementAccessExpression;
export type MemberKey = ts.MemberName | ts.StringLiteralLike;

const isInheritedByAll = (name: string): boolean =>
  name === "constructor" || objectPrototypeConversion(name) !== undefined;

/** Whether the receiver is `this` or `X.prototype`: taken for an object, whose `constructor` is the program's own. */
const isOffThisOrPrototype = ({ expression }: MemberAccess): boolean =>
  expression.kind === ts.SyntaxKind.ThisKeyword ||
  (ts.isPropertyAccessExpression(expression) && expression.name.text === "prototype");

/**
 * (#8600) The families of the prototypes on which objects and functions inherit the member `name`: Object.prototype,
 * (#9416) for `constructor` Function.prototype too.
 */
function rootFamiliesOf(name: string): readonly RealmFamily[] {
  if (!isInheritedByAll(name)) return [];
  return name === "constructor" ? ["object", "function"] : ["object"];
}

/** {@link rootFamiliesOf} the member `access`, no store, may read there, also after `delete` of an own one. */
export function rootFamiliesRead(
  access: MemberAccess,
  name: MemberKey,
  mayReadRoot?: (name: MemberKey) => boolean,
): readonly RealmFamily[] {
  const families = rootFamiliesOf(name.text);
  if (!families.length || (name.text === "constructor" && isOffThisOrPrototype(access))) return [];
  return isDeleteOperand(access) || mayReadRoot?.(name) !== false ? families : [];
}

/**
 * (#9167) The wrappers whose prototype `access` may read the member `name` on, one that every value inherits, or
 * (#9149) one that no `name` spells. Such a read off a primitive `this` stays the run-time abort.
 */
export function wrappersRead(
  access: MemberAccess,
  name: MemberKey | undefined,
  wrappersOf: (access: MemberAccess) => readonly NativeWrapperConstructor[] = () => NATIVE_WRAPPER_CONSTRUCTORS,
): readonly NativeWrapperConstructor[] {
  if (isDeleteOperand(access) || isStoreOnlyTarget(access)) return [];
  const reads = name ? isInheritedByAll(name.text) : !isOffThisOrPrototype(access) && !isSuperProperty(access);
  return reads ? wrappersOf(access) : [];
}

/** (#9147) Whether `access` reads a `constructor` to call, construct or hand on, not to compare it or read its member. */
export function takesConstructorValue(access: MemberAccess, name: MemberKey): boolean {
  if (name.text !== "constructor" || isOffThisOrPrototype(access) || isObservedConstructor(name)) return false;
  const use = outermostParenthesized(access);
  const user = use.parent;
  const ofMember =
    (ts.isPropertyAccessExpression(user) || ts.isElementAccessExpression(user)) && user.expression === use;
  return !ofMember;
}

/** The spelled key by which `node`, an element of an object pattern, takes a member: `{ at }`, `{ ["at"]: f }`. */
export function takenKey(node: ts.Node): string | undefined {
  const name = takenPropertyName(node);
  const key = name && ts.isComputedPropertyName(name) ? name.expression : name;
  return key && ((ts.isIdentifier(key) && key === name) || ts.isStringLiteralLike(key)) ? key.text : undefined;
}

/** (#8600) {@link rootFamiliesOf} the member that `node`, an element of an object pattern, takes off its value. */
export const rootFamiliesTaken = (node: ts.Node): readonly RealmFamily[] => rootFamiliesOf(takenKey(node) ?? "");
