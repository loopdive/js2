// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The Object constructor, its statics and the wrappers they may create. */
import { ts } from "../../ts-api.js";
import { OBJECT_STATIC_NAMES } from "../../runtime/contracts/native-realm-catalog.js";
import {
  PRIMITIVE_OBJECT_CONSTRUCTORS,
  type PrimitiveObjectConstructor,
} from "../../runtime/contracts/primitive-object-constructors.js";
import { isInertIntrinsicUse, sourceLetsIntrinsicEscape } from "../../shared/intrinsic-prototype-writes.js";
import { HELD_OBJECT_STATICS, OBJECT_OF_PRIMITIVE, type RealmConstructor } from "../program/builtin-prototype-keys.js";
import { writesMember } from "../realm/realm-member-writes.js";
import { nativeObjectStaticCall } from "../realm/realm-static-call.js";

export function objectUseSurvey(readsGlobal: boolean, wrappers: Set<PrimitiveObjectConstructor>) {
  // (#7580) The statics a value read reaches by name (`Object.defineProperty` that is no folded call).
  const survey = {
    staticValues: new Set<string>(),
    readsObjectValue: readsGlobal,
    localRecords: false,
    fixedDataSites: 0,
    note,
    finish,
    folded,
  };
  function note(
    node: ts.Node,
    read: { readonly ctor: RealmConstructor | undefined; readonly member: string | undefined } | undefined,
  ) {
    survey.localRecords ||= ts.isObjectLiteralExpression(node) && !!ts.findAncestor(node, ts.isFunctionLike);
    if (read?.ctor?.family === "object") {
      const identifier = node as ts.Identifier;
      survey.readsObjectValue ||= !isInertIntrinsicUse(identifier) || writesMember(identifier);
      objectWraps(identifier).forEach((kind) => wrappers.add(kind));
      if (read.member !== undefined && OBJECT_STATIC_NAMES.includes(read.member)) survey.staticValues.add(read.member);
    }
    if (!ts.isCallExpression(node)) return;
    const name = nativeObjectStaticCall(node, () => true)?.name;
    if (name === "freeze" || name === "defineProperty" || name === "defineProperties") survey.fixedDataSites++;
    if (name === "assign" && mayAssignToString(node)) wrappers.add("String");
    return name;
  }
  let foldsObjectStatic = false;
  function folded() {
    foldsObjectStatic = true;
  }
  // A static read at run time can be replaced via ({}).constructor even without a bare Object value.
  function finish(sourceFiles: readonly ts.SourceFile[], handsOnConstructor: boolean) {
    const { staticValues, readsObjectValue } = survey;
    const mutableObjectStatics = (staticValues.size > 0 || readsObjectValue) && !foldsObjectStatic;
    const escapes =
      (mutableObjectStatics && handsOnConstructor) ||
      readsGlobal ||
      sourceFiles.some((file) => sourceLetsIntrinsicEscape(file, "Object"));
    const heldStatics = escapes ? new Set([...HELD_OBJECT_STATICS, ...staticValues]) : staticValues;
    return { mutableObjectStatics, escapes, heldStatics };
  }
  return survey;
}

// (#7574) The wrapper kinds `Object(v)` / `new Object(v)` may make of its first argument: a literal's, else all.
function objectWraps(node: ts.Identifier): readonly PrimitiveObjectConstructor[] {
  const site = node.parent;
  if (!(ts.isCallExpression(site) || ts.isNewExpression(site)) || site.expression !== node) return [];
  const [argument] = site.arguments ?? [];
  if (argument === undefined) return [];
  if (ts.isStringLiteralLike(argument)) return [OBJECT_OF_PRIMITIVE.string];
  if (ts.isBigIntLiteral(argument)) return [OBJECT_OF_PRIMITIVE.bigint];
  if (ts.isNumericLiteral(argument)) return [OBJECT_OF_PRIMITIVE.number];
  if (argument.kind === ts.SyntaxKind.TrueKeyword || argument.kind === ts.SyntaxKind.FalseKeyword)
    return [OBJECT_OF_PRIMITIVE.boolean];
  return PRIMITIVE_OBJECT_CONSTRUCTORS;
}

/** (#8624) Whether `Object.assign(target, …)` may answer a String object: only syntax tells that `target` is no string. */
function mayAssignToString({ arguments: [target] }: ts.CallExpression): boolean {
  return !(
    target === undefined ||
    ts.isObjectLiteralExpression(target) ||
    ts.isArrayLiteralExpression(target) ||
    ts.isNewExpression(target) ||
    ts.isFunctionLike(target)
  );
}
