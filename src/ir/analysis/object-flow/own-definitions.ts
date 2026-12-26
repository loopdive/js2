// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9664) `Object.defineProperty(this, "id", { value: … })` and `Object.defineProperties(this, { id: { value: … } })` as
// statements of a class's constructor. They run once for each object, so where nothing else stores the property it is a
// field: no code sees that a store would fail.
import type { ts } from "../../../ts-api.js";
import { ts as api } from "../../../ts-api.js";
import type { Machine } from "./machine.js";
import { canNameSlot } from "./slot-names.js";

/** The `value: …` of a descriptor. */
export type OwnDefinition = ts.PropertyAssignment & { readonly parent: ts.ObjectLiteralExpression };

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
  { valueAt, outside }: Pick<Machine, "valueAt"> & { readonly outside: Pick<Machine["outside"], "mayHaveStored"> },
): OwnDefinitions | undefined {
  if (!api.isCallExpression(call) || !isInConstructor(call) || !api.isPropertyAccessExpression(call.expression))
    return undefined;
  const { text: method } = call.expression.name;
  const [self, ...args] = call.arguments;
  if ((method !== "defineProperty" && method !== "defineProperties") || self?.kind !== api.SyntaxKind.ThisKeyword)
    return undefined;
  const each = method === "defineProperty" ? ofOne(args) : ofAll(args);
  if (!each || new Set(each.map(definedName)).size < each.length) return undefined;
  const { types, open } = valueAt(call.expression);
  const isBuiltIn = [...types].every(
    (type) => typeof type !== "string" && type.isBuiltIn && type.origin.at === `Object.${method}`,
  );
  return isBuiltIn && !open && !outside.mayHaveStored(method) ? { method, self, args, each } : undefined;
}

/** The key of the property that the descriptor around `definition` is for. */
export function definedName({ parent: { parent } }: OwnDefinition): string {
  const key = api.isCallExpression(parent) ? parent.arguments[1]! : (parent as ts.PropertyAssignment).name;
  return (key as ts.StringLiteralLike | ts.Identifier).text;
}

/** Whether the descriptor says so, which has no other flags than those that are spelled out. */
export const isEnumerable = ({ parent }: OwnDefinition): boolean =>
  parent.properties.some(
    (property) =>
      api.isPropertyAssignment(property) &&
      (property.name as ts.Identifier).text === "enumerable" &&
      property.initializer.kind === api.SyntaxKind.TrueKeyword,
  );

/** Whether it is a statement of a constructor's own body, whose every run is that of another object. */
const isInConstructor = ({ parent }: ts.CallExpression): boolean =>
  api.isExpressionStatement(parent) && api.isBlock(parent.parent) && api.isConstructorDeclaration(parent.parent.parent);

function ofOne([key, descriptor, ...others]: readonly ts.Expression[]): readonly OwnDefinition[] | undefined {
  if (!key || !api.isStringLiteralLike(key) || !canNameSlot(key.text) || others.length > 0) return undefined;
  const value = valueIn(descriptor);
  return value && [value];
}

function ofAll([descriptors, ...others]: readonly ts.Expression[]): readonly OwnDefinition[] | undefined {
  if (!descriptors || !api.isObjectLiteralExpression(descriptors) || others.length > 0) return undefined;
  const values = descriptors.properties.map((property) =>
    api.isPropertyAssignment(property) && isSpelled(property.name) && canNameSlot(property.name.text)
      ? valueIn(property.initializer)
      : undefined,
  );
  return values.every((value) => value !== undefined) ? values : undefined;
}

/** The value in a descriptor that has one, and flags that are spelled out. */
function valueIn(descriptor: ts.Expression | undefined): OwnDefinition | undefined {
  if (!descriptor || !api.isObjectLiteralExpression(descriptor)) return undefined;
  let value: OwnDefinition | undefined;
  for (const property of descriptor.properties) {
    if (!api.isPropertyAssignment(property) || !isSpelled(property.name)) return undefined;
    if (property.name.text === "value" && !value && !makesFunction(property.initializer))
      value = property as OwnDefinition;
    else if (!FLAGS.has(property.name.text) || !isBoolean(property.initializer)) return undefined;
  }
  return value;
}

const FLAGS: ReadonlySet<string> = new Set(["configurable", "enumerable", "writable"]);

const isSpelled = (name: ts.PropertyName): name is ts.Identifier | ts.StringLiteral =>
  api.isIdentifier(name) || api.isStringLiteral(name);

const isBoolean = ({ kind }: ts.Expression): boolean =>
  kind === api.SyntaxKind.TrueKeyword || kind === api.SyntaxKind.FalseKeyword;

/** The value is lowered twice where some objects are no structs, which the code of a function cannot be. */
const makesFunction = (node: ts.Node): boolean =>
  api.isFunctionLike(node) || api.isClassLike(node) || api.forEachChild(node, makesFunction) === true;
