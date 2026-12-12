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
 *
 * (#7580) A call `Object.m(…)` is answered by the folded built-in without reading `Object.m`. The invariant that
 * makes this right is the kernel's, not this walk's: no run-time write reaches a static of `Object`, because the
 * kernel aborts every define, and every [[Set]] or delete that would take effect, on `%Object%`
 * (`NativeRealmIntrinsic.fixed`), whatever route obtained the object (an alias, the root's `constructor` under any
 * key, a descriptor's `value`). The walk decides only precision: which statics a call through a value may be
 * (`staticValues`), every held one where `Object` is handed on (`var O = Object`, `f(Object)`), else those a read
 * names.
 */
import { materializesStableArguments } from "./analysis/ast-scope.js";
import { isIteratorKeyOrTypeof } from "./dynamic-member-keys.js";
import { ts } from "../ts-api.js";
import {
  isNonReferenceName,
  occurrenceIsWriteTarget,
  outermostParenthesized,
  skipOuterExpressions,
} from "../shared/binding-writes.js";
import { everyYieldedValue } from "./analysis/carrier-expression.js";
import { readsGlobalThisObject } from "./builtin-global-binding.js";
import { holdsRegExpExec, type ProgramObjects, type RegExpMatchPart } from "./program/dynamic-value-kinds.js";
import { parseRegExpLiteralText } from "../shared/regexp-static.js";
import {
  nativeObjectStaticCall,
  objectTagCallReceiver,
  realmReceiverRead,
  type RealmGlobals,
} from "./realm-static-call.js";
import {
  BUILTIN_RUNG_NAMES,
  HELD_OBJECT_STATICS,
  PROTOTYPE_METHOD_NAMES,
  VALUE_BUILTIN_NAMES,
  NATIVE_STRING_METHOD_NAMES,
  WRAPPER_OF_PRIMITIVE,
  isFamilyPrimitive,
  realmConstructorId,
  realmObjectOf,
  realmObjectsOfMethod,
  type FamilyPrimitive,
  type RealmFamily,
  type RealmObject,
} from "./program/builtin-prototype-keys.js";
import type { NativeWrapperConstructor } from "../runtime/contracts/native-realm-catalog.js";
import { sourceLetsIntrinsicEscape } from "../shared/intrinsic-prototype-writes.js";
import {
  isNativeNumberDecimalFormatMethod,
  REGEXP_EXEC_METHOD,
  STRING_MATCH_METHOD,
  STRING_FROM_CHAR_CODE,
  unmodelledMathMethod,
} from "../runtime/contracts/native-realm-catalog.js";
import { isOwnKeyListStatic } from "./runtime/contracts/manifest.js";
import { isFunctionLocalDeclaration } from "./function-declaration-values.js";
import { isClassDefinition } from "../shared/class-syntax.js";
import { planTopLevelThis, type TopLevelThisPlan } from "./this-binding.js";
import { isObjectLiteralMethod } from "./ordinary-object-closure-signatures.js";

/** The realm's exec result still lacks the match indices requested by a literal's d flag. */
const unbuiltMatchParts = (text: string): RegExpMatchPart[] =>
  parseRegExpLiteralText(text).flags.includes("d") ? ["indices"] : [];

/**
 * `node` spells a member the source calls or defines at that site, so reads no value there: the `m` of `x.m(…)`, of
 * `{ m: v }` or of `x.m = v`.
 */
const isCalledOrDefinedMember = (node: ts.Node): boolean => {
  const access = node.parent;
  if (ts.isPropertyAssignment(access) || ts.isMethodDeclaration(access)) return access.name === node;
  if (!ts.isPropertyAccessExpression(access) || access.name !== node) return false;
  const site = access.parent;
  return (
    (ts.isCallExpression(site) && site.expression === access) ||
    (ts.isBinaryExpression(site) && site.left === access && site.operatorToken.kind === ts.SyntaxKind.EqualsToken)
  );
};

/**
 * `readsDeclarationValue`: (#7354 F1b) a function declaration is read as a value (`function-declaration-values.ts`),
 * or (#7372 2a) an Annex B block function is made as one (`annexb-block-function-values.ts`).
 * Such a function, like a function expression or (#7840) a class, is a constructor whose `prototype` is an ordinary
 * object the source spells nowhere, so either one admits the object kind too. `readsScriptProperty`: (#7372 slice 3)
 * a bare name is a property of the global object (`script-var-properties.ts`), so the program reaches that object.
 */
export function programObjects(
  sourceFiles: readonly ts.SourceFile[],
  readsDeclarationValue: boolean,
  globals: RealmGlobals,
  topLevelThis: TopLevelThisPlan = planTopLevelThis(),
  isolatedSymbolBinding: (node: ts.Identifier) => boolean = () => false,
  readsScriptProperty: (node: ts.Identifier) => boolean = () => false,
): ProgramObjects {
  let present = readsDeclarationValue;
  let functions = readsDeclarationValue;
  let namesSymbol = false;
  const prototypeMethodNames = new Set<string>();
  const methodValues = new Set<string>();
  const objectMethodValues = new Map<string, readonly RealmObject[]>();
  let globalObject = false;
  let argumentsObjects = false;
  const familyPrototypes = new Set<FamilyPrimitive>();
  let deletes = false;
  let createsFromPrototype = false;
  const regexpUnbuiltMatchParts = new Set<RegExpMatchPart>();
  let namesMatch = false;
  let namesMatchResult = false;
  const realmObjects = new Set<RealmObject>();
  let parsesJson = false;
  let mathOwnProperties = false;
  const memberNames = new Set<string>();
  let readsString = false;
  let namesFromCharCode = false;
  let valueOfPresenceKeys: Set<ts.Node> | undefined;
  let callsStringMethods = false;
  const realmFamilies = new Set<RealmFamily>();
  const wrappers = new Set<NativeWrapperConstructor>();
  // (#7354 G1) The realm constructor or (#7709) plain object `node` reads as the unchanged global (`identifier-read.ts`
  // reads it the same way, through `realmIntrinsicRead`), and (#7580) the member it reads off it: a member name, a
  // label or a binding of the same spelling is no such read, nor a receiver the front end folds (`realmReceiverRead`),
  // which reaches no object.
  const realmRead = (node: ts.Identifier) => {
    const ctor = realmConstructorId(node.text);
    const object = realmObjectOf(node.text);
    if ((ctor === undefined && object === undefined) || isNonReferenceName(node) || !globals.isPristineGlobal(node))
      return undefined;
    // (#7934) The proven `Symbol.iterator` key and `typeof Symbol` are folded: they reach no object.
    if (isIteratorKeyOrTypeof(node) && isolatedSymbolBinding(node)) return undefined;
    const { folded, member } = realmReceiverRead(node, globals);
    return folded ? undefined : { ctor, object, member };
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
  // (#7557) The `toString` and the `call` of the object tag the front end folds (`objectTagCallReceiver`) name no
  // member the program reads: the fold answers the tag.
  const isFoldedTagName = (node: ts.Node): boolean => {
    const access = node.parent;
    if (!ts.isPropertyAccessExpression(access) || access.name !== node) return false;
    const site = ts.isCallExpression(access.parent) ? access.parent : access.parent.parent;
    if (!ts.isCallExpression(site) || (site.expression !== access && site.expression !== access.parent)) return false;
    const receiver = objectTagCallReceiver(site);
    return receiver !== undefined && globals.isPristineGlobal(receiver);
  };
  // (#7580) The statics a value read reaches by name (`Object.defineProperty` that is no folded call).
  const staticValues = new Set<string>();
  const visit = (node: ts.Node): void => {
    argumentsObjects ||= materializesStableArguments(node);
    callsStringMethods ||= ts.isPropertyAccessExpression(node) && NATIVE_STRING_METHOD_NAMES.has(node.name.text);
    const read = ts.isIdentifier(node) ? realmRead(node) : undefined;
    const ctor = read?.ctor;
    if (ctor !== undefined) realmFamilies.add(ctor.family);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword) {
      const keys: ts.Node[] = [];
      const knownValueOf = everyYieldedValue(node.left, (operand) => {
        const key = skipOuterExpressions(operand);
        if (!ts.isStringLiteralLike(key) || key.text !== "valueOf") return false;
        keys.push(key);
        return true;
      });
      if (knownValueOf) {
        realmFamilies.add("object");
        for (const key of keys) (valueOfPresenceKeys ??= new Set()).add(key);
      }
    }
    readsString ||= ctor?.name === "String";
    parsesJson ||=
      ts.isIdentifier(node) &&
      read?.object?.family === "json" &&
      (read.member === undefined || read.member === "parse") &&
      !ts.isTypeOfExpression(outermostParenthesized(node).parent);
    if (read?.object !== undefined) {
      realmObjects.add(read.object);
      // A reference to the pristine singleton needs its ordinary shape when it escapes, a different
      // property is observed, or the direct pow member is replaced. A direct unimplemented method stays refused.
      if (read.object.family === "math" && (read.member === undefined || !unmodelledMathMethod(read.member)))
        mathOwnProperties ||= read.member !== "pow" || occurrenceIsWriteTarget(node.parent);
    }
    // (#7579) An array literal makes an array, as `Array(…)` does.
    if (ts.isArrayLiteralExpression(node)) realmFamilies.add("array");
    if (ts.isRegularExpressionLiteral(node)) {
      realmFamilies.add("regexp");
      unbuiltMatchParts(node.text).forEach((part) => regexpUnbuiltMatchParts.add(part));
    }
    // (#7561) `new X(…)` and `X.prototype` are how a program obtains a wrapper of X or its prototype.
    const access = node.parent;
    if (
      ctor?.family === "wrapper" &&
      ((ts.isNewExpression(access) && access.expression === node) || read?.member === "prototype")
    )
      wrappers.add(ctor.name);
    if (ctor !== undefined && isFamilyPrimitive(ctor.family) && read?.member === "prototype")
      familyPrototypes.add(ctor.family);
    if (ctor?.family === "object") {
      objectWraps(node as ts.Identifier).forEach((kind) => wrappers.add(kind));
      if (read?.member !== undefined && HELD_OBJECT_STATICS.includes(read.member)) staticValues.add(read.member);
    }
    const objectStatic = ts.isCallExpression(node) ? nativeObjectStaticCall(node, () => true)?.name : undefined;
    present ||=
      ts.isObjectLiteralExpression(node) ||
      ts.isFunctionExpression(node) ||
      isFunctionLocalDeclaration(node) ||
      isClassDefinition(node) ||
      objectStatic !== undefined;
    if (isOwnKeyListStatic(objectStatic)) realmFamilies.add("array");
    deletes ||= ts.isDeleteExpression(node);
    createsFromPrototype ||= objectStatic === "create";
    functions ||=
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isAccessor(node) ||
      isObjectLiteralMethod(node) ||
      isFunctionLocalDeclaration(node) ||
      isClassDefinition(node);
    namesSymbol ||=
      ts.isIdentifier(node) &&
      node.text === "Symbol" &&
      !isNonReferenceName(node) &&
      !(isIteratorKeyOrTypeof(node) && isolatedSymbolBinding(node));
    globalObject ||=
      topLevelThis(node) === "script" ||
      readsGlobalThisObject(node, globals.isPristineGlobal) ||
      (ts.isIdentifier(node) && readsScriptProperty(node));
    if (ts.isPropertyAccessExpression(node)) memberNames.add(node.name.text);
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
      memberNames.add(node.argumentExpression.text);
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && !isFoldedTagName(node)) {
      if (PROTOTYPE_METHOD_NAMES.has(node.text) || isNativeNumberDecimalFormatMethod(node.text))
        prototypeMethodNames.add(node.text);
      namesFromCharCode ||= node.text === STRING_FROM_CHAR_CODE;
      namesMatch ||= node.text === STRING_MATCH_METHOD;
      namesMatchResult ||= namesMatch || node.text === REGEXP_EXEC_METHOD;
      if (VALUE_BUILTIN_NAMES.has(node.text) && !valueOfPresenceKeys?.has(node) && !isCalledOrDefinedMember(node)) {
        const owners = realmObjectsOfMethod(node.text);
        if (owners.length === 0) methodValues.add(node.text);
        else objectMethodValues.set(node.text, owners);
      }
    }
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  // The symbol-free concat algorithm cannot serve a call here. A read of the property alone still returns the builtin.
  if (namesSymbol) methodValues.delete("concat");
  if (mathOwnProperties) realmFamilies.add("math");
  for (const { family, modelled } of realmObjects)
    if (modelled === undefined || modelled.some((name) => memberNames.has(name))) realmFamilies.add(family);
  // (#7771) JSON.parse's text determines its result: a parsed Array or ordinary Object exposes its prototype though
  // the source has no literal or constructor of that family. Its reviver is a function value, called with three
  // arguments through the built-in caller's dispatcher, which `parse` held as a value brings (`reviverCall`).
  if (parsesJson) {
    realmFamilies.add("array");
    realmFamilies.add("object");
    methodValues.add("parse");
    functions = true;
    present = true;
  }
  // (#7709) A realm plain object's method name reads its method only where the program holds the object (`var log`).
  for (const [name, owners] of objectMethodValues)
    if (owners.some(({ family }) => realmFamilies.has(family))) methodValues.add(name);
  if (readsString && namesFromCharCode) methodValues.add(STRING_FROM_CHAR_CODE);
  // (#7557) Object.prototype.valueOf, called through a value, answers a primitive `this` with ToObject's wrapper.
  if (methodValues.has("valueOf") && realmFamilies.has("object"))
    Object.values(WRAPPER_OF_PRIMITIVE).forEach((kind) => wrappers.add(kind));
  const escapes = sourceFiles.some((file) => sourceLetsIntrinsicEscape(file, "Object"));
  if (escapes || [...staticValues].some(isOwnKeyListStatic)) realmFamilies.add("array");
  // A string `match` argument makes a RegExp, so a program that can call String.prototype.match holds that family.
  if (namesMatch && (callsStringMethods || wrappers.has("String"))) realmFamilies.add("regexp");
  // (#7715) The realm's `exec`, and (#7920) String.prototype.match through it, answer an Array, so a program that can
  // call either holds the Array family.
  if (namesMatchResult && holdsRegExpExec({ realmFamilies, regexpUnbuiltMatchParts })) realmFamilies.add("array");
  // A borrowed array method boxes Boolean and Number receivers, which can escape through an inherited length accessor.
  // (#7694) This over-approximates: the wrappers are reserved whenever an array method is read as a value, though no
  // call may pass a primitive `this`; deciding that needs the call sites' receiver kinds, which this scan lacks. The
  // two wrappers cost about 8 KB per such program (measured in the #7694 issue notes). It follows the Array family's
  // last source (including RegExp.prototype.exec) so a borrowed call there still boxes.
  if (BUILTIN_RUNG_NAMES.array.some((name) => methodValues.has(name)) && realmFamilies.has("array")) {
    wrappers.add(WRAPPER_OF_PRIMITIVE.boolean);
    wrappers.add(WRAPPER_OF_PRIMITIVE.number);
    if (methodValues.has("concat")) wrappers.add(WRAPPER_OF_PRIMITIVE.string);
  }
  // (#7661) A String method the realm runs needs String.prototype held, but makes no String object.
  const mayHoldStringObjects = wrappers.has("String");
  if (callsStringMethods) {
    wrappers.add("String");
    realmFamilies.add("wrapper");
  }
  // (#7007) `toFixed` / `toPrecision` read as a member are looked up on the live Number.prototype.
  if ([...memberNames].some(isNativeNumberDecimalFormatMethod)) {
    wrappers.add("Number");
    realmFamilies.add("wrapper");
  }
  return {
    ...(argumentsObjects ? { argumentsObjects: true as const } : {}),
    present: present || argumentsObjects || globalObject || realmFamilies.has("error"),
    functions,
    namesSymbol,
    prototypeMethodNames,
    methodValues,
    globalObject,
    realmFamilies,
    mathOwnProperties,
    wrappers,
    familyPrototypes,
    mayHoldStringObjects,
    staticValues: escapes ? new Set(HELD_OBJECT_STATICS) : staticValues,
    deletes,
    createsFromPrototype,
    regexpUnbuiltMatchParts,
  };
}
