// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9161, #10131) CreateDecoratorContextObject of the decorators proposal: a fresh ordinary object for each call of a
 * decorator, with `kind`, `name`, for an element `static`, `private` and `access`, then `metadata` and `addInitializer`.
 */
import { isStaticElement } from "../../shared/class-syntax.js";
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { ts } from "../../ts-api.js";
import { when } from "../arrays/place-loops.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { coerceIrValueToExternref } from "../dynamic/value-coercion.js";
import { isUndefined, not } from "../dynamic/value-tests.js";
import { emitBuiltInFunction, type BuiltInFunctionHost } from "../functions/built-in-function.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { boxedBoolean, boxedString } from "../objects/boxed-constants.js";
import { emitDefineDataProperty } from "../objects/define-data-property.js";
import { createLiteralObject } from "../objects/literal-descriptors.js";
import { emitPreparedHasProperty } from "../objects/native-in.js";
import { emitRecord, recordSlot, setRecordSlot } from "../objects/realm-record.js";
import { objectStaticHelper } from "../program/dynamic-object-statics.js";
import { lowerRealmIntrinsicRead } from "../realm/realm-intrinsics.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { classRecordName } from "./class-record.js";
import { emitAddInitializer } from "./extra-initializers.js";
import { privateMember, privateNameIn } from "./private-elements.js";

/** What is decorated, as the contexts of its decorators say it. */
export interface Decorated {
  readonly kind: "class" | "method" | "getter" | "setter" | "field" | "accessor";
  /** A property key or a string. */
  readonly name: IrValueId;
  /** The element, and the record of its class; none for a class. An auto-accessor's is its getter. */
  readonly element?: { readonly node: NamedElement; readonly record: IrValueId };
  /** The class's `context.metadata` ({@link emitMetadata}). */
  readonly metadata: IrValueId;
  /** The list its `addInitializer` adds to (`extra-initializers.ts`). */
  readonly initializers: IrValueId;
}

export type NamedElement = ts.ClassElement & { readonly name: ts.PropertyName };

/** Defines `value` as an ordinary property of the fresh `object`. */
export const defineProperty = (b: IrFunctionBuilder, object: IrValueId, key: string, value: IrValueId): void =>
  emitDefineDataProperty(
    b,
    object,
    b.emitCoerceToExternref(b.emitStringConst(key)),
    coerceIrValueToExternref(b, value),
    FULL_DATA_DESCRIPTOR,
  );

/** The context of one call of a decorator, whose `state` its `addInitializer` asks. */
export function decoratorContext(cx: BuiltInFunctionHost, decorated: Decorated, state: IrValueId): IrValueId {
  const { builder: b } = cx;
  const { kind, name, element, metadata } = decorated;
  const object = createLiteralObject(b);
  defineProperty(b, object, "kind", boxedString(b, kind));
  defineProperty(b, object, "name", name);
  if (element) {
    defineProperty(b, object, "static", boxedBoolean(b, isStaticElement(element.node)));
    defineProperty(b, object, "private", boxedBoolean(b, ts.isPrivateIdentifier(element.node.name)));
    defineProperty(b, object, "access", access(cx, decorated));
  }
  defineProperty(b, object, "metadata", metadata);
  defineProperty(b, object, "addInitializer", emitAddInitializer(cx, state));
  return object;
}

type AccessStep = (b: IrFunctionBuilder, args: readonly IrValueId[], held: IrValueId) => IrValueId;

/** CreateDecoratorAccessObject: `has`, and the `get` and `set` that the element's kind allows. */
function access(cx: BuiltInFunctionHost, { kind, name, element }: Decorated): IrValueId {
  const { node, record } = element!;
  const steps = ts.isPrivateIdentifier(node.name) ? privateSteps(node.name, node.parent) : PUBLIC_STEPS;
  const { builder: b } = cx;
  const held = ts.isPrivateIdentifier(node.name) ? record : keyRecord(b, name);
  const object = createLiteralObject(b);
  const define = (member: keyof typeof steps, length: number) => {
    const run: AccessStep = steps[member];
    const made = emitBuiltInFunction(cx, { name: member, length }, [held], (body, args, [only]) =>
      run(body, args, only!),
    );
    defineProperty(b, object, member, made);
  };
  define("has", 1);
  if (kind !== "setter") define("get", 1);
  if (kind !== "method" && kind !== "getter") define("set", 2);
  return object;
}

/** A record that holds the property key `name`, which a function reads back as a dynamic value. */
function keyRecord(b: IrFunctionBuilder, name: IrValueId): IrValueId {
  const record = emitRecord(b);
  setRecordSlot(b, record, "key", name);
  return record;
}

const boxedCondition = (b: IrFunctionBuilder, condition: IrValueId) =>
  b.emitBox(condition, irDynamic(JS_TAG_IDS.Boolean));

const nothing = (b: IrFunctionBuilder) => b.emitDynUndefined(JS_TAG_IDS.Undefined);

const PUBLIC_STEPS: Readonly<Record<"has" | "get" | "set", AccessStep>> = {
  has: (b, [object], held) => boxedCondition(b, emitPreparedHasProperty(b, object!, recordSlot(b, held, "key"))),
  get: (b, [object], held) => b.emitDynMemberGet(object!, recordSlot(b, held, "key")),
  set: (b, [object, value], held) => {
    b.emitDynMemberSet(object!, recordSlot(b, held, "key"), value!);
    return nothing(b);
  },
};

/** The steps for the private `name` of `node`, over the class's record. */
function privateSteps(name: ts.PrivateIdentifier, node: ts.Node): typeof PUBLIC_STEPS {
  const host = (builder: IrFunctionBuilder, record: IrValueId) => ({
    builder,
    scope: new Map([[classRecordName(node as ts.ClassLikeDeclaration), { kind: "local", value: record }]]),
  });
  return {
    has: (b, [object], record) => boxedCondition(b, privateNameIn(name, () => object!, host(b, record))!),
    get: (b, [object], record) => privateMember(name, () => object!, host(b, record))!.read(),
    set: (b, [object, value], record) => {
      privateMember(name, () => object!, host(b, record))!.write(value!);
      return nothing(b);
    },
  };
}

const metadataKey = (b: IrFunctionBuilder): IrValueId =>
  b.emitDynMemberGet(lowerRealmIntrinsicRead("%Symbol%", b), boxedString(b, "metadata"));

/**
 * The metadata object of a class, which inherits from the one of its `heritage`; `undefined` as long as the program has not
 * given `Symbol` its `metadata`, which no edition of ECMAScript has yet.
 */
export function emitMetadata(b: IrFunctionBuilder, heritage: IrValueId | undefined): IrValueId {
  const key = metadataKey(b);
  const absent = () => nothing(b);
  const inherited = () =>
    heritage === undefined
      ? absent()
      : b.emitIfElseValue(
          b.emitTagTest(heritage, JS_TAG_IDS.Null),
          absent,
          () => b.emitDynMemberGet(heritage, key),
          irDynamic(),
        );
  const make = () => {
    const parent = inherited();
    const inheriting = () =>
      b.emitCall(irRuntimeFuncRef(objectStaticHelper("create")), [parent, absent()], irDynamic())!;
    return b.emitIfElseValue(isUndefined(b, parent), () => emitRecord(b), inheriting, irDynamic());
  };
  return b.emitIfElseValue(isUndefined(b, key), absent, make, irDynamic());
}

/** Defines the `metadata` of a class on its value, where it has one, as its property `Symbol.metadata`. */
export function defineMetadata(b: IrFunctionBuilder, metadata: IrValueId, classValue: IrValueId): void {
  const define = () => {
    const attributes = createLiteralObject(b);
    defineProperty(b, attributes, "value", metadata);
    for (const flag of ["writable", "enumerable", "configurable"])
      defineProperty(b, attributes, flag, boxedBoolean(b, true));
    const operands = [classValue, metadataKey(b), attributes].map((each) => coerceIrValueToExternref(b, each));
    b.emitCall(irRuntimeFuncRef(objectStaticHelper("defineProperty")), operands, irDynamic());
  };
  when(b, not(b, isUndefined(b, metadata)), define);
}
