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
 * Folded Object statics bypass property lookup, so a realm containing any such call keeps its statics fixed.
 * When Object escapes and every static call reads the current method, the realm can allow ordinary writes.
 * Calls through a saved function value still dispatch by its intrinsic identity.
 */
import { materializesStableArguments } from "../analysis/ast-scope.js";
import { isIteratorKeyOrTypeof, iteratorKeyReceiver } from "../dynamic/dynamic-member-keys.js";
import { ts } from "../../ts-api.js";
import { isSyncGeneratorFunction } from "../async/generator-selection.js";
import {
  isNonReferenceName,
  occurrenceIsWriteTarget,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { everyYieldedValue } from "../analysis/carrier-expression.js";
import { readsGlobalThisObject } from "../realm/builtin-global-binding.js";
import {
  holdsRegExpExec,
  namesUnheldSymbol,
  type ProgramObjects,
  type RegExpMatchPart,
} from "../program/dynamic-value-kinds.js";
import { parseRegExpLiteralText } from "../../shared/regexp-static.js";
import {
  nativeObjectStaticCall,
  objectTagCallReceiver,
  realmReceiverRead,
  type RealmGlobals,
} from "../realm/realm-static-call.js";
import {
  ITERATION_KINDS,
  BUILTIN_RUNG_NAMES,
  COLLECTION_DEFAULT_ITERATION,
  COLLECTION_ITERATOR_KINDS,
  HELD_OBJECT_STATICS,
  PROTOTYPE_METHOD_NAMES,
  VALUE_BUILTIN_NAMES,
  NATIVE_STRING_METHOD_NAMES,
  WRAPPER_OF_PRIMITIVE,
  isFamilyPrimitive,
  realmConstructorId,
  realmObjectOf,
  familiesOfMethodValue,
  type FamilyPrimitive,
  type RealmFamily,
  type RealmObject,
} from "../program/builtin-prototype-keys.js";
import type { NativeWrapperConstructor } from "../../runtime/contracts/native-realm-catalog.js";
import { REGEXP_SYMBOL_METHODS } from "../../runtime/contracts/regexp-symbol-methods.js";
import { isInertIntrinsicUse, sourceLetsIntrinsicEscape } from "../../shared/intrinsic-prototype-writes.js";
import {
  OBJECT_STATIC_NAMES,
  isNativeNumberDecimalFormatMethod,
  REGEXP_COMPILE_METHOD,
  REGEXP_EXEC_METHOD,
  STRING_MATCH_METHOD,
  STRING_FROM_CHAR_CODE,
} from "../../runtime/contracts/native-realm-catalog.js";
import { ownKeyListOf } from "../runtime/contracts/manifest.js";
import { isFunctionLocalDeclaration } from "../functions/function-declaration-values.js";
import { isClassDefinition } from "../../shared/class-syntax.js";
import { planTopLevelThis, type TopLevelThisPlan } from "../functions/this-binding.js";
import { classHeritage } from "../classes/derived-constructors.js";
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
 * (#8347) Whether the `replace` member `access` may be called with a function replacement: any use but a call of it
 * whose second argument is absent or a string literal.
 */
const mayReplaceWithFunction = (access: ts.PropertyAccessExpression | ts.ElementAccessExpression): boolean => {
  const call = access.parent;
  if (!ts.isCallExpression(call) || call.expression !== access) return true;
  const replacement = call.arguments[1];
  return replacement !== undefined && !ts.isStringLiteralLike(replacement);
};

/**
 * How a read of a wrapper constructor obtains a wrapper of it: (#7561) `new X(…)` and `X.prototype` do; (#8142) so
 * does `X` read as a value (`[].map(String)`), which is also called or constructed through that value.
 */
function wrapperUse(node: ts.Identifier, member: string | undefined): "value" | "wrapper" | undefined {
  if (!isInertIntrinsicUse(node) || BUILTIN_RUNG_NAMES.call.some((name) => name === member)) return "value";
  const access = node.parent;
  return (ts.isNewExpression(access) && access.expression === node) || member === "prototype" ? "wrapper" : undefined;
}

/** The family of the realm constructor `callee` names, if it names one. */
const constructorFamily = (callee: ts.Expression): RealmFamily | undefined =>
  ts.isIdentifier(callee) ? realmConstructorId(callee.text)?.family : undefined;

/**
 * (#8126) `node` may run GetIterator on a value it does not spell: a for-of, a spread, an array pattern, a `yield*`, or
 * a collection or TypedArray constructed from an argument.
 */
const iteratesValue = (node: ts.Node): boolean => {
  if (ts.isNewExpression(node)) {
    const family = constructorFamily(node.expression);
    return (family === "collection" || family === "typedArray") && (node.arguments?.length ?? 0) > 0;
  }
  return (
    ts.isForOfStatement(node) ||
    ts.isSpreadElement(node) ||
    ts.isArrayBindingPattern(node) ||
    (ts.isYieldExpression(node) && node.asteriskToken !== undefined) ||
    (ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isArrayLiteralExpression(node.left))
  );
};

/**
 * (#8129) The value the source at `node` runs GetIterator on, where it spells one: a for-of's, a spread's or a
 * `yield*`'s operand, an array pattern's initializer or assigned value, the first argument of a keyed collection's
 * constructor or of an Array's or a TypedArray's `from`, or the receiver of a `[Symbol.iterator]` read.
 */
function iteratedOperand(node: ts.Node): ts.Expression | undefined {
  if (ts.isForOfStatement(node) || ts.isSpreadElement(node)) return node.expression;
  if (ts.isNewExpression(node))
    return constructorFamily(node.expression) === "collection" ? node.arguments?.[0] : undefined;
  if (ts.isYieldExpression(node)) return node.asteriskToken && node.expression;
  if (ts.isVariableDeclaration(node)) return ts.isArrayBindingPattern(node.name) ? node.initializer : undefined;
  if (ts.isBinaryExpression(node))
    return node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isArrayLiteralExpression(node.left)
      ? node.right
      : undefined;
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    const family =
      ts.isPropertyAccessExpression(callee) && callee.name.text === "from" && constructorFamily(callee.expression);
    return family === "array" || family === "typedArray" ? node.arguments[0] : undefined;
  }
  return ts.isElementAccessExpression(node) && iteratorKeyReceiver(node.argumentExpression) !== undefined
    ? node.expression
    : undefined;
}

/** (#8129) Whether the source at `node` iterates a value `stringTyped` types as a string. */
function iteratesStringAt(node: ts.Node, stringTyped: (node: ts.Expression) => boolean): boolean {
  // A catch binding has no initializer to inspect. Any nested array pattern may receive a string.
  if (ts.isArrayBindingPattern(node)) {
    let owner: ts.Node = node.parent;
    while (ts.isBindingElement(owner) || ts.isObjectBindingPattern(owner) || ts.isArrayBindingPattern(owner))
      owner = owner.parent;
    if (ts.isVariableDeclaration(owner) && ts.isCatchClause(owner.parent)) return true;
  }
  const operand = iteratedOperand(node);
  return operand !== undefined && stringTyped(operand);
}

/** What `programObjects` reads of the program's lane, each documented there. */
interface ProgramLane {
  readonly codeStrictness?: (node: ts.Node) => boolean;
  readonly generatorObjects?: boolean;
  readonly stringTyped?: (node: ts.Expression) => boolean;
}

/** (#8139) A `yield*` of a sync generator. */
function isSyncDelegation(node: ts.Node): boolean {
  if (!ts.isYieldExpression(node) || node.asteriskToken === undefined) return false;
  const fn = ts.findAncestor(node.parent, ts.isFunctionLike);
  return fn !== undefined && isSyncGeneratorFunction(fn);
}

/** (#8157) The read whose descriptor can hold an accessor's getter, on `Object` and on `Reflect`. */
const DESCRIPTOR_READ = "getOwnPropertyDescriptor";

/**
 * (#8157) Whether a node reads a property descriptor: a folded `Object.getOwnPropertyDescriptor` call, or Reflect's
 * read as that member or as a value. Object's static read by name or through an escape is in `staticValues`.
 */
function readsDescriptor(
  objectStatic: string | undefined,
  read: { readonly object?: RealmObject; readonly member?: string } | undefined,
): boolean {
  return (
    objectStatic === DESCRIPTOR_READ ||
    (read?.object?.family === "reflect" && (read.member === undefined || read.member === DESCRIPTOR_READ))
  );
}

/**
 * `readsDeclarationValue`: (#7354 F1b) a function declaration is read as a value (`function-declaration-values.ts`),
 * or (#7372 2a) an Annex B block function is made as one (`annexb-block-function-values.ts`).
 * Such a function, like a function expression or (#7840) a class, is a constructor whose `prototype` is an ordinary
 * object the source spells nowhere, so either one admits the object kind too. `readsScriptProperty`: (#7372 slice 3)
 * a bare name is a property of the global object (`script-var-properties.ts`), so the program reaches that object.
 * `lane.codeStrictness`: the program's code strictness. `lane.generatorObjects`: (#8038) a generator object is a realm
 * object (the native lane's frames), so a sync generator holds the generator family. `lane.stringTyped`: (#8129) whether
 * the checker types a value as a string (a String object too), which a String iterator iterates.
 */
export function programObjects(
  sourceFiles: readonly ts.SourceFile[],
  readsDeclarationValue: boolean,
  globals: RealmGlobals,
  topLevelThis: TopLevelThisPlan = planTopLevelThis(),
  isolatedSymbolBinding: (node: ts.Identifier) => boolean = () => false,
  readsScriptProperty: (node: ts.Identifier) => boolean = () => false,
  { codeStrictness, generatorObjects = false, stringTyped = () => false }: ProgramLane = {},
): ProgramObjects {
  let present = readsDeclarationValue;
  let functions = readsDeclarationValue;
  let namesSymbol = false;
  let iteratorKey = false;
  let delegatesYield = false;
  let derivedClasses = false;
  const prototypeMethodNames = new Set<string>();
  const methodValues = new Set<string>();
  const gatedMethodValues = new Map<string, readonly RealmFamily[]>();
  let globalObject = false;
  let argumentsObjects = false;
  const familyPrototypes = new Set<FamilyPrimitive>();
  let deletes = false;
  let createsFromPrototype = false;
  const regexpUnbuiltMatchParts = new Set<RegExpMatchPart>();
  let namesRegExpStringMethod = false;
  let recompilesRegExp = false;
  let needsMatchArray = false;
  const realmObjects = new Set<RealmObject>();
  let parsesJson = false;
  let argumentLists = false;
  let replacesWithFunction = false;
  let readsDescriptors = false;
  let mathOwnProperties = false;
  let foldsObjectStatic = false;
  let readsObjectValue = false;
  let withEnvironment = false;
  const memberNames = new Set<string>();
  let namesArrayIterationKind = false;
  let namesIterableCollection = false;
  let iterates = false;
  let iteratesString = false;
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
    if (folded && ctor?.family === "object" && member !== "prototype") foldsObjectStatic = true;
    return folded ? undefined : { ctor, object, member };
  };
  // `receiver` is the unchanged global `Object`: a member read off it is a static of the constructor.
  const isObjectConstructor = (receiver: ts.Expression): boolean =>
    ts.isIdentifier(receiver) && receiver.text === "Object" && globals.isPristineGlobal(receiver);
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
    argumentsObjects ||= materializesStableArguments(
      node,
      (ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) && codeStrictness?.(node) !== undefined,
    );
    callsStringMethods ||= ts.isPropertyAccessExpression(node) && NATIVE_STRING_METHOD_NAMES.has(node.name.text);
    const read = ts.isIdentifier(node) ? realmRead(node) : undefined;
    const ctor = read?.ctor;
    if (ctor !== undefined) realmFamilies.add(ctor.family);
    namesIterableCollection ||= COLLECTION_ITERATOR_KINDS.some((name) => name === ctor?.name);
    withEnvironment ||= ts.isWithStatement(node);
    iterates ||= iteratesValue(node);
    iteratesString ||= iteratesStringAt(node, stringTyped);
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
    // (#7979) Reflect.apply and Reflect.construct read their argument list through the built-in caller; a Reflect read
    // as a value may reach either.
    argumentLists ||=
      read?.object?.family === "reflect" &&
      (read.member === undefined || read.member === "apply" || read.member === "construct");
    // (#8005) Reflect.ownKeys answers a realm array.
    if (read?.object?.family === "reflect" && (read.member === undefined || ownKeyListOf("Reflect", read.member)))
      realmFamilies.add("array");
    if (read?.object !== undefined) {
      realmObjects.add(read.object);
      // A reference to the pristine singleton needs its ordinary shape when it escapes, a different
      // property is observed, or the direct pow member is replaced.
      if (read.object.family === "math")
        mathOwnProperties ||= read.member !== "pow" || occurrenceIsWriteTarget(node.parent);
    }
    // (#7579) An array literal makes an array, as `Array(…)` does.
    if (ts.isArrayLiteralExpression(node)) realmFamilies.add("array");
    if (generatorObjects && isSyncGeneratorFunction(node)) realmFamilies.add("generator");
    delegatesYield ||= generatorObjects && isSyncDelegation(node);
    derivedClasses ||=
      ts.isClassLike(node) && ![undefined, ts.SyntaxKind.NullKeyword].includes(classHeritage(node)?.kind);
    if (ts.isRegularExpressionLiteral(node)) {
      realmFamilies.add("regexp");
      unbuiltMatchParts(node.text).forEach((part) => regexpUnbuiltMatchParts.add(part));
    }
    if (ctor?.family === "wrapper") {
      const use = wrapperUse(node as ts.Identifier, read?.member);
      if (use !== undefined) wrappers.add(ctor.name);
      if (use === "value") methodValues.add(ctor.name);
    }
    if (ctor !== undefined && isFamilyPrimitive(ctor.family) && read?.member === "prototype")
      familyPrototypes.add(ctor.family);
    if (ctor?.family === "object") {
      readsObjectValue ||= !isInertIntrinsicUse(node as ts.Identifier);
      objectWraps(node as ts.Identifier).forEach((kind) => wrappers.add(kind));
      if (read?.member !== undefined && OBJECT_STATIC_NAMES.includes(read.member)) staticValues.add(read.member);
    }
    const objectStatic = ts.isCallExpression(node) ? nativeObjectStaticCall(node, () => true)?.name : undefined;
    present ||=
      ts.isObjectLiteralExpression(node) ||
      ts.isFunctionExpression(node) ||
      isFunctionLocalDeclaration(node) ||
      isClassDefinition(node) ||
      objectStatic !== undefined;
    if (ownKeyListOf("Object", objectStatic) !== undefined) realmFamilies.add("array");
    deletes ||= ts.isDeleteExpression(node);
    createsFromPrototype ||= objectStatic === "create";
    readsDescriptors ||= readsDescriptor(objectStatic, read);
    functions ||=
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isAccessor(node) ||
      isObjectLiteralMethod(node) ||
      isFunctionLocalDeclaration(node) ||
      isClassDefinition(node);
    iteratorKey ||=
      ts.isPropertyAccessExpression(node) &&
      node.name.text === "iterator" &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "Symbol";
    namesSymbol ||=
      ts.isIdentifier(node) &&
      node.text === "Symbol" &&
      !isNonReferenceName(node) &&
      !(isIteratorKeyOrTypeof(node) && isolatedSymbolBinding(node));
    globalObject ||=
      topLevelThis(node) === "script" ||
      readsGlobalThisObject(node, globals.isPristineGlobal) ||
      (ts.isIdentifier(node) && readsScriptProperty(node));
    const memberRead = ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) ? node : undefined;
    const member = memberRead && memberName(memberRead);
    if (memberRead !== undefined && member !== undefined) {
      memberNames.add(member);
      replacesWithFunction ||= (member === "replace" || member === "replaceAll") && mayReplaceWithFunction(memberRead);
      // (#8114) Object.keys, Object.values and Object.entries create no array iterator.
      namesArrayIterationKind ||=
        ITERATION_KINDS.some((kind) => kind === member) && !isObjectConstructor(memberRead.expression);
    }
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && !isFoldedTagName(node)) {
      if (PROTOTYPE_METHOD_NAMES.has(node.text) || isNativeNumberDecimalFormatMethod(node.text))
        prototypeMethodNames.add(node.text);
      namesFromCharCode ||= node.text === STRING_FROM_CHAR_CODE;
      namesRegExpStringMethod ||= REGEXP_STRING_METHODS.has(node.text);
      recompilesRegExp ||= node.text === REGEXP_COMPILE_METHOD;
      needsMatchArray ||= namesRegExpStringMethod || node.text === REGEXP_EXEC_METHOD;
      if (VALUE_BUILTIN_NAMES.has(node.text) && !valueOfPresenceKeys?.has(node) && !isCalledOrDefinedMember(node)) {
        const families = familiesOfMethodValue(node.text);
        if (families.length === 0) methodValues.add(node.text);
        else gatedMethodValues.set(node.text, families);
      }
    }
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  // A program that names `Symbol` without holding the realm's refuses ToPrimitive of an object, which a detached
  // concat's body needs. A read of the property alone still returns the builtin.
  if (namesUnheldSymbol({ namesSymbol, realmFamilies })) methodValues.delete("concat");
  if (mathOwnProperties) realmFamilies.add("math");
  if (realmFamilies.has("typedArray")) realmFamilies.add("buffer").add("array");
  if (realmFamilies.has("proxy")) realmFamilies.add("array"); // [[Call]] and [[Construct]] trap argument lists
  // (#8114) `keys`, `values` and `entries` of an array or a TypedArray create an array iterator; (#8119) so does its
  // @@iterator, which is their `values` read as a value.
  if ((namesArrayIterationKind || iteratorKey) && (realmFamilies.has("array") || realmFamilies.has("typedArray"))) {
    realmFamilies.add("arrayIterator");
    if (iteratorKey) methodValues.add("values");
  }
  // (#8126) A Map or a Set iterator is created by `entries`, `keys` or `values`, by @@iterator (`entries` or `values`
  // read as a value), and by an iteration that may reach a Map or a Set (Array.from included).
  if (namesIterableCollection && (iterates || namesArrayIterationKind || iteratorKey || memberNames.has("from"))) {
    realmFamilies.add("collectionIterator");
    if (iteratorKey) Object.values(COLLECTION_DEFAULT_ITERATION).forEach((name) => methodValues.add(name));
  }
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
  // (#8249) A with call resolves the callee as a value. Object.prototype.constructor
  // can also yield Object without an explicit escape of the global identifier.
  if (realmFamilies.has("object") && (readsObjectValue || memberNames.has("constructor") || withEnvironment))
    methodValues.add("Object");
  if (readsString && namesFromCharCode) methodValues.add(STRING_FROM_CHAR_CODE);
  reserveToObjectWrappers(realmFamilies, wrappers, methodValues);
  const escapes = sourceFiles.some((file) => sourceLetsIntrinsicEscape(file, "Object"));
  const heldStatics = escapes ? new Set([...HELD_OBJECT_STATICS, ...staticValues]) : staticValues;
  if (escapes || [...staticValues].some((name) => ownKeyListOf("Object", name))) realmFamilies.add("array");
  const symbolMethods = namesSymbol ? regexpSymbolMethods(sourceFiles) : undefined;
  // `match`, `search` and `matchAll` construct a RegExp when the argument has no corresponding symbol method.
  if (namesRegExpStringMethod && (callsStringMethods || wrappers.has("String"))) realmFamilies.add("regexp");
  if (holdsRegExpExec({ realmFamilies, regexpUnbuiltMatchParts }))
    reserveExecResults(realmFamilies, needsMatchArray, memberNames.has("matchAll"), symbolMethods);
  // (#8347) A RegExp replace's function replacement takes the captures as an argument list; without the RegExp family
  // no search value is a RegExp.
  if (replacesWithFunction && realmFamilies.has("regexp")) argumentLists = true;
  reserveArrayWrappers(realmFamilies, wrappers, memberNames, methodValues);
  // (#7661) A String method the realm runs, and (#8129) a String iterator (where the source may iterate a string or
  // read its @@iterator), needs String.prototype held, but makes no String object.
  if (iteratesString) realmFamilies.add("stringIterator");
  const mayHoldStringObjects = wrappers.has("String");
  if (callsStringMethods || iteratesString) {
    wrappers.add("String");
    realmFamilies.add("wrapper");
  }
  // (#7709, #7933) A method name of a realm plain object or a keyed collection reads that method only where the
  // program holds its family (`var log`), so this follows every addition of a family that has one.
  for (const [name, families] of gatedMethodValues)
    if (families.some((family) => realmFamilies.has(family))) methodValues.add(name);
  // (#7007) `toFixed` / `toPrecision` read as a member are looked up on the live Number.prototype.
  if ([...memberNames].some(isNativeNumberDecimalFormatMethod)) {
    wrappers.add("Number");
    realmFamilies.add("wrapper");
  }
  return {
    ...(argumentsObjects ? { argumentsObjects: true as const } : {}),
    ...(argumentLists ? { argumentLists: true as const } : {}),
    ...(readsDescriptors || heldStatics.has(DESCRIPTOR_READ) ? { readsDescriptors: true as const } : {}),
    ...(symbolMethods === undefined ? {} : { regexpSymbolMethods: symbolMethods }),
    ...(recompilesRegExp ? { recompilesRegExp: true as const } : {}),
    ...(iteratorKey ? { iteratorKey: true as const } : {}),
    ...(delegatesYield ? { delegatesYield: true as const } : {}),
    ...(derivedClasses ? { derivedClasses: true as const } : {}),
    present: present || argumentsObjects || globalObject || realmFamilies.has("error"),
    functions,
    namesSymbol,
    prototypeMethodNames,
    methodValues,
    globalObject,
    realmFamilies,
    mathOwnProperties,
    mutableObjectStatics: readsObjectValue && !foldsObjectStatic,
    wrappers,
    familyPrototypes,
    mayHoldStringObjects,
    staticValues: heldStatics,
    deletes,
    createsFromPrototype,
    regexpUnbuiltMatchParts,
  };
}

/** The String methods that construct a RegExp from an argument that is none. */
const REGEXP_STRING_METHODS: ReadonlySet<string> = new Set([STRING_MATCH_METHOD, "search", "matchAll"]);

/** The statics that answer an object's symbol keys, so that no program need spell one. */
const SYMBOL_KEY_STATICS: ReadonlySet<string> = new Set([
  "getOwnPropertySymbols",
  "getOwnPropertyDescriptors",
  "ownKeys",
]);

/** The name a member access spells: the `m` of `x.m` or `x["m"]`. */
const memberName = (access: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | undefined => {
  if (ts.isPropertyAccessExpression(access)) return access.name.text;
  return ts.isStringLiteralLike(access.argumentExpression) ? access.argumentExpression.text : undefined;
};

/** The member of the identifier `Symbol` that `node` reads by its name. */
const symbolMember = (node: ts.Node): string | undefined => {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return undefined;
  const owner = skipOuterExpressions(node.expression);
  return ts.isIdentifier(owner) && owner.text === "Symbol" ? memberName(node) : undefined;
};

/**
 * (#8389) `ProgramObjects.regexpSymbolMethods` of a program that names `Symbol`. Any use of `Symbol` but a call or a
 * member spelled by its name hands it on, and so does `Symbol.prototype`, whose `constructor` it is. The remaining
 * ways to it (a symbol's own `constructor`, `globalThis.Symbol`) stop by name or at run time.
 */
function regexpSymbolMethods(sourceFiles: readonly ts.SourceFile[]): ReadonlySet<string> {
  const names = new Set<string>(REGEXP_SYMBOL_METHODS.map(({ name }) => name));
  const spelled = new Set<string>();
  let handedOn = false;
  const visit = (node: ts.Node): void => {
    const member = symbolMember(node);
    if (member !== undefined && names.has(member)) spelled.add(member);
    // @@split constructs by %RegExp%'s @@species, which this symbol can replace.
    if (member === "species") spelled.add("split");
    handedOn ||=
      member === "prototype" ||
      ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && SYMBOL_KEY_STATICS.has(node.text)) ||
      (ts.isIdentifier(node) && node.text === "Symbol" && !isNonReferenceName(node) && !isInertIntrinsicUse(node));
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  return handedOn ? names : spelled;
}

/**
 * RegExpBuiltinExec creates an Array for a successful exec, match or search; (#8411) both matchAll methods make a
 * RegExp String iterator, which answers them, and (#8431) @@split an Array of the parts.
 */
function reserveExecResults(
  realmFamilies: Set<RealmFamily>,
  needsMatchArray: boolean,
  namesMatchAll: boolean,
  symbolMethods: ReadonlySet<string> | undefined,
): void {
  const matchesAll = namesMatchAll || symbolMethods?.has("matchAll");
  if (needsMatchArray || matchesAll || symbolMethods?.has("split")) realmFamilies.add("array");
  if (matchesAll) realmFamilies.add("regexpStringIterator");
}

/**
 * (#7557) Object.prototype.valueOf, called through a value, answers a primitive `this` with ToObject's wrapper.
 * Indirect Object(value) takes an arbitrary primitive too.
 */
function reserveToObjectWrappers(
  realmFamilies: ReadonlySet<RealmFamily>,
  wrappers: Set<NativeWrapperConstructor>,
  methodValues: ReadonlySet<string>,
): void {
  if ((methodValues.has("valueOf") || methodValues.has("Object")) && realmFamilies.has("object"))
    Object.values(WRAPPER_OF_PRIMITIVE).forEach((kind) => wrappers.add(kind));
}

function reserveArrayWrappers(
  realmFamilies: Set<RealmFamily>,
  wrappers: Set<NativeWrapperConstructor>,
  memberNames: ReadonlySet<string>,
  methodValues: ReadonlySet<string>,
): void {
  // Array.prototype.toLocaleString performs GetV on each live element. Its wrapper and the inherited
  // Object.prototype.toLocaleString are observable even when the source names neither constructor.
  if (realmFamilies.has("array") && memberNames.has(BUILTIN_RUNG_NAMES.localeString)) {
    realmFamilies.add("object");
    realmFamilies.add("wrapper");
    Object.values(WRAPPER_OF_PRIMITIVE).forEach((kind) => wrappers.add(kind));
  }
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
}

// (#7574) The wrapper kinds `Object(v)` / `new Object(v)` may make of its first argument: a literal's, else all.
function objectWraps(node: ts.Identifier): readonly NativeWrapperConstructor[] {
  const site = node.parent;
  if (!(ts.isCallExpression(site) || ts.isNewExpression(site)) || site.expression !== node) return [];
  const [argument] = site.arguments ?? [];
  if (argument === undefined) return [];
  if (ts.isStringLiteralLike(argument)) return [WRAPPER_OF_PRIMITIVE.string];
  if (ts.isNumericLiteral(argument)) return [WRAPPER_OF_PRIMITIVE.number];
  if (argument.kind === ts.SyntaxKind.TrueKeyword || argument.kind === ts.SyntaxKind.FalseKeyword)
    return [WRAPPER_OF_PRIMITIVE.boolean];
  return Object.values(WRAPPER_OF_PRIMITIVE);
}
