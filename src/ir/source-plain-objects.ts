// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 O2, O2b) What a Prepared program's source allows its ordinary objects (`ProgramObjects`), in one walk. On
 * this path an object literal, (F1b) a constructor's `prototype` and (O1) a native `Object` static (`Object.create`'s
 * object, `Object.getOwnPropertyDescriptor`'s record) are the only producers of an ordinary object, so
 * the source decides whether the object kind is admitted. OrdinaryToPrimitive is decided at run time (`ordinary-to-primitive.ts`) and needs to know only
 * whether `@@toPrimitive` is reachable, i.e. whether the program names `Symbol`.
 *
 * (#7354 M1, C1) A built-in prototype is one a program can change only where it can obtain it: (#7561) a wrapper's
 * (`wrappers`), (#7352, #7574) Array's or the root through its family (`realmFamilies`). A receiver the front end
 * folds (a native `Object` static's call, the intercepted `Object.prototype.toString.call(v)`) reaches none.
 */
import { ts } from "../ts-api.js";
import { isNonReferenceName } from "../shared/binding-writes.js";
import type { ProgramObjects } from "./program/dynamic-value-kinds.js";
import { foldedRealmReceiver, nativeObjectStaticCall } from "./realm-static-call.js";
import {
  STRING_TRIM_METHOD,
  WRAPPER_OF_PRIMITIVE,
  realmConstructorId,
  type RealmConstructor,
  type RealmFamily,
} from "./program/builtin-prototype-keys.js";
import type { NativeWrapperConstructor } from "../runtime/contracts/native-realm-catalog.js";
import { isFunctionLocalDeclaration } from "./function-declaration-values.js";
import { isScriptThis } from "./this-binding.js";

/**
 * `readsDeclarationValue`: (#7354 F1b) a function declaration is read as a value (`function-declaration-values.ts`),
 * or (#7372 2a) an Annex B block function is made as one (`annexb-block-function-values.ts`).
 * Such a function, like a function expression, is a constructor whose `prototype` is an ordinary object the source
 * spells nowhere, so either one admits the object kind too.
 */
export function programObjects(
  sourceFiles: readonly ts.SourceFile[],
  readsDeclarationValue: boolean,
  isPristineGlobal: (identifier: ts.Identifier) => boolean,
): ProgramObjects {
  let present = readsDeclarationValue;
  let functions = readsDeclarationValue;
  let namesSymbol = false;
  let globalObject = false;
  const realmFamilies = new Set<RealmFamily>();
  const wrappers = new Set<NativeWrapperConstructor>();
  // (#7354 G1) The family of the realm constructor `node` reads as the unchanged global (`identifier-read.ts` reads it
  // the same way, through `realmIntrinsicRead`): a member name, a label or a binding of the same spelling is no such
  // read, nor a receiver the front end folds (`foldedRealmReceiver`), which reaches no object.
  const constructorRead = (node: ts.Identifier): RealmConstructor | undefined => {
    const ctor = realmConstructorId(node.text);
    return ctor === undefined ||
      isNonReferenceName(node) ||
      !isPristineGlobal(node) ||
      foldedRealmReceiver(node, isPristineGlobal)
      ? undefined
      : ctor;
  };
  // (#7574) The wrapper kinds `Object(v)` / `new Object(v)` may make of its first argument: a literal's, else all.
  const objectWraps = (node: ts.Identifier): readonly NativeWrapperConstructor[] => {
    const site = node.parent;
    if (!(ts.isCallExpression(site) || ts.isNewExpression(site)) || site.expression !== node) return [];
    const [argument] = site.arguments ?? [];
    if (argument === undefined) return [];
    if (ts.isStringLiteralLike(argument)) return [WRAPPER_OF_PRIMITIVE.string];
    if (ts.isNumericLiteral(argument)) return [WRAPPER_OF_PRIMITIVE.number];
    if (argument.kind === ts.SyntaxKind.TrueKeyword || argument.kind === ts.SyntaxKind.FalseKeyword)
      return [WRAPPER_OF_PRIMITIVE.boolean];
    return Object.values(WRAPPER_OF_PRIMITIVE);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === STRING_TRIM_METHOD) {
      wrappers.add("String");
      realmFamilies.add("wrapper");
    }
    const ctor = ts.isIdentifier(node) ? constructorRead(node) : undefined;
    if (ctor !== undefined) realmFamilies.add(ctor.family);
    // (#7561) `new X(…)` and `X.prototype` are how a program obtains a wrapper of X or its prototype.
    const access = node.parent;
    if (
      ctor?.family === "wrapper" &&
      ((ts.isNewExpression(access) && access.expression === node) ||
        (ts.isPropertyAccessExpression(access) && access.name.text === "prototype"))
    )
      wrappers.add(ctor.name);
    if (ctor?.family === "object") objectWraps(node as ts.Identifier).forEach((kind) => wrappers.add(kind));
    present ||=
      ts.isObjectLiteralExpression(node) ||
      ts.isFunctionExpression(node) ||
      isFunctionLocalDeclaration(node) ||
      (ts.isCallExpression(node) && nativeObjectStaticCall(node, () => true) !== undefined);
    functions ||=
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isAccessor(node) ||
      isFunctionLocalDeclaration(node);
    namesSymbol ||= ts.isIdentifier(node) && node.text === "Symbol" && !isNonReferenceName(node);
    globalObject ||= isScriptThis(node);
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  return {
    present: present || globalObject || realmFamilies.has("error"),
    functions,
    namesSymbol,
    globalObject,
    realmFamilies,
    wrappers,
  };
}
