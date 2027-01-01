// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9664) `Object.defineProperty(this, "id", { value: … })` and `Object.defineProperties(this, { id: { value: … } })` as
// statements of a class's constructor. They run once for each object, so where nothing else stores the property it is a
// field: no code sees that a store would fail.
import type { ts } from "../../../ts-api.js";
import { ts as api } from "../../../ts-api.js";
import { isNothing, objectsOf } from "./known.js";
import type { Machine } from "./machine.js";
import type { AbstractObject } from "./objects.js";
import { onlyBuiltIn } from "./only-built-in.js";
import { canNameSlot } from "./property-values.js";

/** What a descriptor says that is spelled out. */
interface Descriptor {
  /** Its `value: …`. */
  readonly value: ts.PropertyAssignment;
  readonly isEnumerable: boolean;
  readonly isWritable: boolean;
}

export interface OwnDefinition extends Descriptor {
  /** The key of the property. */
  readonly name: string;
}

type Define = "defineProperty" | "defineProperties";

export interface OwnDefinitions {
  readonly method: Define;
  readonly self: ts.Expression;
  /** The arguments behind it. */
  readonly args: readonly ts.Expression[];
  readonly each: readonly OwnDefinition[];
}

/** The definitions of the call where they have this form, and its callee is no other function than that of the language. */
export function ownDefinitions(
  call: ts.Node,
  { valueAt, outside }: Pick<Machine, "valueAt"> & { readonly outside: Pick<Machine["outside"], "leaves"> },
): OwnDefinitions | undefined {
  if (!api.isCallExpression(call) || !isInConstructor(call) || !api.isPropertyAccessExpression(call.expression))
    return undefined;
  const { text: method } = call.expression.name;
  const [self, ...args] = call.arguments;
  if ((method !== "defineProperty" && method !== "defineProperties") || self?.kind !== api.SyntaxKind.ThisKeyword)
    return undefined;
  const each = method === "defineProperty" ? ofOne(args) : ofAll(args);
  if (!each || new Set(each.map(({ name }) => name)).size < each.length) return undefined;
  const callee = valueAt(call.expression);
  // Nothing is known of it before the analysis has walked it.
  const isBuiltIn = isNothing(callee) || onlyBuiltIn(callee) === `Object.${method}`;
  const isLeft = objectsOf(valueAt(call.expression.expression)).every((holder) => outside.leaves(holder, method));
  const inheritsNothing = each.every(({ value }) =>
    objectsOf(valueAt(value.parent as ts.ObjectLiteralExpression)).every(hasOnlyOwnParts),
  );
  return isBuiltIn && isLeft && inheritsNothing ? { method, self, args, each } : undefined;
}

/** The language also takes a part of a descriptor that `Object.prototype` has. */
const hasOnlyOwnParts = (descriptor: AbstractObject): boolean =>
  [...descriptor.chain()].every((each) => each === descriptor || !PARTS.some((part) => each.stores(part)));

/** Whether it is a statement of a constructor's own body, whose every run is that of another object. */
const isInConstructor = ({ parent }: ts.CallExpression): boolean =>
  api.isExpressionStatement(parent) && api.isBlock(parent.parent) && api.isConstructorDeclaration(parent.parent.parent);

function ofOne([key, descriptor, ...others]: readonly ts.Expression[]): readonly OwnDefinition[] | undefined {
  if (!key || !api.isStringLiteralLike(key) || !canNameSlot(key.text) || others.length > 0) return undefined;
  const said = spelledDescriptor(descriptor);
  return said && [{ ...said, name: key.text }];
}

function ofAll([descriptors, ...others]: readonly ts.Expression[]): readonly OwnDefinition[] | undefined {
  if (!descriptors || !api.isObjectLiteralExpression(descriptors) || others.length > 0) return undefined;
  const each = descriptors.properties.map((property) => {
    if (!api.isPropertyAssignment(property) || !isSpelled(property.name) || !canNameSlot(property.name.text))
      return undefined;
    const said = spelledDescriptor(property.initializer);
    return said && { ...said, name: property.name.text };
  });
  return each.every((definition) => definition !== undefined) ? each : undefined;
}

/** What a descriptor says that has a value and flags that are spelled out, each once. */
function spelledDescriptor(descriptor: ts.Expression | undefined): Descriptor | undefined {
  if (!descriptor || !api.isObjectLiteralExpression(descriptor)) return undefined;
  const parts = new Map<string, ts.PropertyAssignment>();
  for (const property of descriptor.properties) {
    if (!api.isPropertyAssignment(property) || !isSpelled(property.name)) return undefined;
    const { text: part } = property.name;
    const isPart =
      part === "value" ? !makesFunction(property) : FLAGS.includes(part) && isBoolean(property.initializer);
    if (!isPart || parts.has(part)) return undefined;
    parts.set(part, property);
  }
  const value = parts.get("value");
  const isSet = (flag: string): boolean => parts.get(flag)?.initializer.kind === api.SyntaxKind.TrueKeyword;
  return value && { value, isEnumerable: isSet("enumerable"), isWritable: isSet("writable") };
}

const FLAGS = ["configurable", "enumerable", "writable"];
const PARTS = [...FLAGS, "get", "set"];

const isSpelled = (name: ts.PropertyName): name is ts.Identifier | ts.StringLiteral =>
  api.isIdentifier(name) || api.isStringLiteral(name);

const isBoolean = ({ kind }: ts.Expression): boolean =>
  kind === api.SyntaxKind.TrueKeyword || kind === api.SyntaxKind.FalseKeyword;

/** The value is lowered twice where some objects are no structs, which the code of a function cannot be. */
const makesFunction = (node: ts.Node): boolean =>
  api.isFunctionLike(node) || api.isClassLike(node) || api.forEachChild(node, makesFunction) === true;
