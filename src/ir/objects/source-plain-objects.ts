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
 * folds (a native `Object` static's call, the intercepted `Object.prototype.toString.call(v)`) reaches none, but
 * (#8523) `getPrototypeOf` hands out the root under any receiver.
 *
 * Folded Object statics bypass property lookup, so a realm containing any such call keeps its statics fixed.
 * When Object escapes and every static call reads the current method, the realm can allow ordinary writes.
 * Calls through a saved function value still dispatch by its intrinsic identity.
 */
import { hasArgumentsFrame, materializesStableArguments } from "../analysis/ast-scope.js";
import { isIteratorKeyOrTypeof } from "../dynamic/dynamic-member-keys.js";
import { ts } from "../../ts-api.js";
import { isAsyncFunction, isSyncGeneratorFunction } from "../async/generator-selection.js";
import { isNonReferenceName, isPlainAssignmentTarget } from "../../shared/binding-writes.js";
import { setsLiteralPrototype } from "../../shared/property-key-fold.js";
import { computedReadKey } from "../realm/realm-member-writes.js";
import { readsGlobalThisObject } from "../realm/builtin-global-binding.js";
import { namesUnheldSymbol, type ProgramObjects } from "../program/dynamic-value-kinds.js";
import {
  nativeObjectStaticCall,
  objectTagCallReceiver,
  realmReceiverRead,
  type RealmGlobals,
} from "../realm/realm-static-call.js";
import {
  BUILTIN_RUNG_NAMES,
  HELD_GLOBALS,
  HELD_OBJECT_STATICS,
  NATIVE_STRING_METHOD_NAMES,
  WRAPPER_OF_PRIMITIVE,
  isFamilyPrimitive,
  isHeritageConstructor,
  realmConstructorId,
  VALUE_CONSTRUCTORS,
  realmObjectOf,
  type FamilyPrimitive,
  type HeritageConstructor,
  type RealmFamily,
} from "../program/builtin-prototype-keys.js";
import { isInertIntrinsicUse, sourceLetsIntrinsicEscape } from "../../shared/intrinsic-prototype-writes.js";
import {
  OBJECT_STATIC_NAMES,
  isNativeNumberDecimalFormatMethod,
  isStringHtmlMethod,
  type NativeWrapperConstructor,
} from "../../runtime/contracts/native-realm-catalog.js";
import { copiesDataProperties } from "../bindings/destructuring-pattern-shape.js";
import { ownKeyListOf } from "../runtime/contracts/manifest.js";
import { isFunctionLocalDeclaration } from "../functions/function-declaration-values.js";
import { isClassDefinition } from "../../shared/class-syntax.js";
import { planTopLevelThis, type TopLevelThisPlan } from "../functions/this-binding.js";
import { classHeritage } from "../classes/derived-constructors.js";
import { isObjectLiteralMethod } from "./ordinary-object-closure-signatures.js";
import { needsPrimitiveWrappers, objectWraps, reserveWrappers } from "./source-held-wrappers.js";
import { isCallSpread, iterationSurvey } from "./source-iteration-survey.js";
import { DESCRIPTOR_READ, DESCRIPTORS_READ, isDescriptorRead, methodNameSurvey } from "./source-method-name-survey.js";
import { mayReadMember, realmObjectSurvey } from "./source-realm-object-survey.js";
import { regExpSurvey } from "./source-regexp-survey.js";

/**
 * How a read of a realm constructor obtains an object of it: (#7561) `new X(…)` and `X.prototype` do at the read
 * (`site`); (#8142) `X` read as a value (`[].map(String)`) is called or constructed through that value. (#8659) Either
 * use reaches the prototype of BigInt and Symbol, whose wrappers no `new` makes.
 */
function constructorUse(node: ts.Identifier, member: string | undefined): "value" | "site" | undefined {
  if (!isInertIntrinsicUse(node) || BUILTIN_RUNG_NAMES.call.some((name) => name === member)) return "value";
  const access = node.parent;
  return (ts.isNewExpression(access) && access.expression === node) || member === "prototype" ? "site" : undefined;
}

/**
 * (#8588) An Annex B HTML method name or `toExponential` is common as a plain key: the member `name` names, written
 * plainly or resolved by the checker to the program's own property (`declaresMember`), is no String or Number method.
 */
function namesOwnKey(
  name: ts.MemberName | ts.StringLiteralLike,
  declaresMember: ProgramLane["declaresMember"],
): boolean {
  const access = name.parent;
  return (
    (isStringHtmlMethod(name.text) || name.text === "toExponential") &&
    ((ts.isPropertyAccessExpression(access) && access.name === name) ||
      (ts.isElementAccessExpression(access) && access.argumentExpression === name)) &&
    (isPlainAssignmentTarget(access) || declaresMember?.(name) === true)
  );
}

/** The key `access` names: its property name, or its string literal element key. */
function memberKeyOf(
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
): ts.MemberName | ts.StringLiteralLike | undefined {
  if (ts.isPropertyAccessExpression(access)) return access.name;
  return ts.isStringLiteralLike(access.argumentExpression) ? access.argumentExpression : undefined;
}

/** What `programObjects` reads of the program's lane. */
export interface ProgramLane {
  /** The program's code strictness. */
  readonly codeStrictness?: (node: ts.Node) => boolean;
  /**
   * (#8038) A generator object is a realm object (the native lane's frames), so a sync generator holds its own family
   * and the parent of its constructor, %Function%.
   */
  readonly generatorObjects?: boolean;
  /** (#8129) Whether the checker types a value as a string (a String object too), which a String iterator iterates. */
  readonly stringTyped?: (node: ts.Expression) => boolean;
  /**
   * (#8551) The program reads the global object by a key it does not spell (`globalThis[name]`), so it reads each
   * built-in a global names as a value.
   */
  readonly globalNames?: boolean;
  /** (#8588) Whether the checker resolves a member name to a property only the program declares. */
  readonly declaresMember?: (name: ts.Node) => boolean;
}

/** (#8139) A `yield*` of a sync generator. */
function isSyncDelegation(node: ts.Node): boolean {
  if (!ts.isYieldExpression(node) || node.asteriskToken === undefined) return false;
  const fn = ts.findAncestor(node.parent, ts.isFunctionLike);
  return fn !== undefined && isSyncGeneratorFunction(fn);
}

/** A function or (#7840) a class whose value may own a `prototype` object. An async function counts too, though it has none. */
const mayOwnPrototype = (node: ts.Node): boolean =>
  ts.isFunctionExpression(node) || isFunctionLocalDeclaration(node) || isClassDefinition(node);

/**
 * (#7557) Whether a node is the `toString` or the `call` of the object tag the front end folds
 * (`objectTagCallReceiver`). It names no member the program reads: the fold answers the tag.
 */
const foldedTagNameTest =
  ({ isPristineGlobal }: RealmGlobals) =>
  (node: ts.Node): boolean => {
    const access = node.parent;
    if (!ts.isPropertyAccessExpression(access) || access.name !== node) return false;
    const site = ts.isCallExpression(access.parent) ? access.parent : access.parent.parent;
    if (!ts.isCallExpression(site) || (site.expression !== access && site.expression !== access.parent)) return false;
    const receiver = objectTagCallReceiver(site);
    return receiver !== undefined && isPristineGlobal(receiver);
  };

/** (#8725) The Object.prototype methods that answer an accessor's getter or setter itself. */
const LOOKUP_METHODS = ["__lookupGetter__", "__lookupSetter__"];

/** Whether `Object.<name>` makes a realm array of own keys: as its answer, or (#8651) to walk them. */
const listsOwnProperties = (name: string | undefined): boolean =>
  ownKeyListOf("Object", name) !== undefined || name === DESCRIPTORS_READ;

/** The families whose objects an operation of another family reads or makes; a row may imply a later one. */
const IMPLIED_FAMILIES: readonly (readonly [family: RealmFamily, ...implied: RealmFamily[]])[] = [
  ["bigintArray", "typedArray", "bigint"], // its elements
  ["atomics", "typedArray"], // every function validates one
  ["sharedBuffer", "buffer"],
  ["typedArray", "buffer", "array"],
  ["proxy", "array"], // [[Call]] and [[Construct]] trap argument lists
];

/**
 * The realm family whose value `node`'s syntax makes: (#7579) an array literal makes an array, as `Array(…)` does, and
 * (#8383) a rest parameter and (#8316) a call's spread; (#8217) a tagged template hands its tag two; (#8334) an object
 * spread or an object rest element lists its source's own keys in one; (#8335) a BigInt literal makes a BigInt, as
 * `BigInt(…)` does, and a RegExp literal a RegExp.
 */
function writtenFamily(node: ts.Node): "array" | "bigint" | "regexp" | undefined {
  if (ts.isBigIntLiteral(node)) return "bigint";
  if (ts.isRegularExpressionLiteral(node)) return "regexp";
  const makesArray =
    ts.isArrayLiteralExpression(node) ||
    ts.isTaggedTemplateExpression(node) ||
    (ts.isParameter(node) && node.dotDotDotToken !== undefined) ||
    isCallSpread(node) ||
    copiesDataProperties(node);
  return makesArray ? "array" : undefined;
}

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
  { codeStrictness, generatorObjects = false, stringTyped, declaresMember, globalNames = false }: ProgramLane = {},
): ProgramObjects {
  let present = readsDeclarationValue;
  let functions = readsDeclarationValue;
  let namesSymbol = globalNames;
  let delegatesYield = false;
  let derivedClasses = false;
  const builtinHeritages = new Set<HeritageConstructor>();
  const methodValues = new Set<string>();
  const methods = methodNameSurvey(sourceFiles);
  const iteration = iterationSurvey(stringTyped, globalNames);
  const realm = realmObjectSurvey(globalNames);
  const regexp = regExpSurvey();
  let computedRead = false;
  let globalObject = false;
  let argumentsObjects = false;
  const familyPrototypes = new Set<FamilyPrimitive>();
  let deletes = false;
  let createsFromPrototype = false;
  let readsDescriptors = globalNames;
  let foldsObjectStatic = false;
  let readsObjectValue = globalNames;
  let withEnvironment = false;
  const memberNames = new Set<string>();
  let readsString = globalNames;
  let callsStringMethods = false;
  let readsNumberFormat = false;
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
  const isFoldedTagName = foldedTagNameTest(globals);
  // (#7580) The statics a value read reaches by name (`Object.defineProperty` that is no folded call).
  const staticValues = new Set<string>();
  const visit = (node: ts.Node): void => {
    computedRead ||= computedReadKey(node) !== undefined;
    argumentsObjects ||= materializesStableArguments(
      node,
      hasArgumentsFrame(node) && codeStrictness?.(node) !== undefined,
    );
    callsStringMethods ||=
      ts.isPropertyAccessExpression(node) &&
      NATIVE_STRING_METHOD_NAMES.has(node.name.text) &&
      !namesOwnKey(node.name, declaresMember);
    const read = ts.isIdentifier(node) ? realmRead(node) : undefined;
    const ctor = read?.ctor;
    if (ctor !== undefined) realmFamilies.add(ctor.family);
    iteration.note(node, ctor);
    realm.note(node, read);
    withEnvironment ||= ts.isWithStatement(node);
    if (methods.notePresenceTest(node)) realmFamilies.add("object");
    readsString ||= ctor?.name === "String";
    const written = writtenFamily(node);
    if (written !== undefined) realmFamilies.add(written);
    if (generatorObjects && isSyncGeneratorFunction(node)) realmFamilies.add("generator").add("function");
    // (#8333) An async function's body is a coroutine, a generator frame, and its call answers a promise.
    if (generatorObjects && isAsyncFunction(node))
      realmFamilies.add("generator").add("function").add("promise").add("asyncFunction");
    delegatesYield ||= generatorObjects && isSyncDelegation(node);
    const heritage = ts.isClassLike(node) ? classHeritage(node) : undefined;
    derivedClasses ||= heritage !== undefined && heritage.kind !== ts.SyntaxKind.NullKeyword;
    const builtinHeritage = heritage && ts.isIdentifier(heritage) ? realmRead(heritage)?.ctor : undefined;
    if (builtinHeritage && isHeritageConstructor(builtinHeritage)) builtinHeritages.add(builtinHeritage);
    if (ts.isRegularExpressionLiteral(node)) regexp.noteLiteral(node);
    const use = ctor && constructorUse(node as ts.Identifier, read?.member);
    if (ctor !== undefined && use !== undefined) {
      if (ctor.family === "wrapper") wrappers.add(ctor.name);
      if (isFamilyPrimitive(ctor.family)) familyPrototypes.add(ctor.family);
      if (use === "value" && VALUE_CONSTRUCTORS.includes(ctor)) {
        methodValues.add(ctor.name);
        iteration.noteValue(ctor);
      }
    }
    if (ctor?.family === "object") {
      readsObjectValue ||= !isInertIntrinsicUse(node as ts.Identifier);
      objectWraps(node as ts.Identifier).forEach((kind) => wrappers.add(kind));
      if (read?.member !== undefined && OBJECT_STATIC_NAMES.includes(read.member)) staticValues.add(read.member);
      realm.noteObjectStatic(read?.member);
    }
    const objectStatic = ts.isCallExpression(node) ? nativeObjectStaticCall(node, () => true)?.name : undefined;
    present ||= ts.isObjectLiteralExpression(node) || mayOwnPrototype(node) || objectStatic !== undefined;
    if (listsOwnProperties(objectStatic)) realmFamilies.add("array");
    realm.noteObjectStatic(objectStatic);
    deletes ||= ts.isDeleteExpression(node);
    createsFromPrototype ||= objectStatic === "create" || setsLiteralPrototype(node);
    // (#8157) Object's static read by name or through an escape is in `staticValues`.
    readsDescriptors ||=
      isDescriptorRead(objectStatic) || mayReadMember(read, "reflect", (member) => member === DESCRIPTOR_READ);
    functions ||=
      mayOwnPrototype(node) || ts.isArrowFunction(node) || ts.isAccessor(node) || isObjectLiteralMethod(node);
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
    const memberKey = memberRead && memberKeyOf(memberRead);
    if (memberRead !== undefined && methods.noteSuperRead(memberRead, memberKey?.text)) realmFamilies.add("object");
    if (memberRead !== undefined && memberKey !== undefined) {
      const member = memberKey.text;
      memberNames.add(member);
      regexp.noteMember(member, memberRead);
      readsNumberFormat ||= isNativeNumberDecimalFormatMethod(member) && !namesOwnKey(memberKey, declaresMember);
      // (#8114) Object.keys, Object.values and Object.entries create no array iterator.
      if (!isObjectConstructor(memberRead.expression)) iteration.noteMember(member);
    }
    if (
      (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
      !isFoldedTagName(node) &&
      !namesOwnKey(node, declaresMember)
    ) {
      if (node.text === "split") realmFamilies.add("array"); // (#8500) its answer
      regexp.noteName(node.text);
      methods.note(node);
      if (node.text === "getPrototypeOf") realmFamilies.add("object"); // (#8523) its answer may be the root
    }
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  if (globalNames) reserveGlobalNames(realmFamilies, wrappers, methodValues);
  const { parsesJson, argumentLists, listsOwnKeys, mathOwnProperties } = realm.reserve(realmFamilies, memberNames);
  for (const [family, ...implied] of IMPLIED_FAMILIES)
    if (realmFamilies.has(family)) implied.forEach((name) => realmFamilies.add(name));
  const { iteratorKey, iteratesString } = iteration.reserve(realmFamilies, methodValues, memberNames);
  // (#7771) JSON.parse's text determines its result: a parsed Array or ordinary Object exposes its prototype though
  // the source has no literal or constructor of that family. Its reviver is a function value, called with three
  // arguments through the built-in caller's dispatcher, which `parse` held as a value brings (`reviverCall`).
  if (parsesJson) {
    realmFamilies.add("array").add("object");
    methodValues.add("parse");
    functions = present = true;
  }
  // (#8249) A with call resolves the callee as a value. Object.prototype.constructor
  // can also yield Object without an explicit escape of the global identifier.
  if (realmFamilies.has("object") && (readsObjectValue || memberNames.has("constructor") || withEnvironment))
    methodValues.add("Object");
  methods.reserve(methodValues, realmFamilies, computedRead || withEnvironment, readsString);
  // A program that names `Symbol` without holding the realm's refuses ToPrimitive of an object, which a detached
  // concat's body needs. A read of the property alone still returns the builtin.
  if (namesUnheldSymbol({ namesSymbol, realmFamilies })) methodValues.delete("concat");
  if (needsPrimitiveWrappers(methodValues, realmFamilies.has("object")))
    Object.values(WRAPPER_OF_PRIMITIVE).forEach((kind) => wrappers.add(kind));
  const escapes = sourceFiles.some((file) => sourceLetsIntrinsicEscape(file, "Object"));
  const heldStatics = escapes ? new Set([...HELD_OBJECT_STATICS, ...staticValues]) : staticValues;
  if (escapes || [...staticValues].some(listsOwnProperties)) realmFamilies.add("array");
  const replacesWithList = regexp.reserve(realmFamilies, callsStringMethods || wrappers.has("String"));
  const mayHoldStringObjects = reserveWrappers(
    { realmFamilies, wrappers, memberNames, methodValues },
    { String: callsStringMethods || iteratesString, Number: readsNumberFormat },
  );
  return {
    ...(argumentsObjects ? { argumentsObjects: true as const } : {}),
    ...(argumentLists || replacesWithList ? { argumentLists: true as const } : {}),
    ...(listsOwnKeys ? { listsOwnKeys: true as const } : {}),
    ...(readsDescriptors ||
    [...heldStatics].some(isDescriptorRead) ||
    LOOKUP_METHODS.some((m) => methods.prototypeMethodNames.has(m))
      ? { readsDescriptors: true as const }
      : {}),
    ...(iteratorKey ? { iteratorKey: true as const } : {}),
    ...(delegatesYield ? { delegatesYield: true as const } : {}),
    ...(derivedClasses ? { derivedClasses: true as const } : {}),
    ...(builtinHeritages.size > 0 ? { builtinHeritages } : {}),
    present: present || argumentsObjects || globalObject || realmFamilies.has("error"),
    functions,
    namesSymbol,
    prototypeMethodNames: methods.prototypeMethodNames,
    methodValues,
    globalObject,
    ...(globalNames ? { globalNames: true as const } : {}),
    realmFamilies,
    mathOwnProperties,
    mutableObjectStatics: readsObjectValue && !foldsObjectStatic,
    wrappers,
    familyPrototypes,
    mayHoldStringObjects,
    staticValues: heldStatics,
    deletes,
    createsFromPrototype,
    regexpUnbuiltMatchParts: regexp.regexpUnbuiltMatchParts,
  };
}

/** (#8551) What a program holds that may read every built-in the global object names as a value. */
function reserveGlobalNames(
  realmFamilies: Set<RealmFamily>,
  wrappers: Set<NativeWrapperConstructor>,
  methodValues: Set<string>,
): void {
  for (const { family } of HELD_GLOBALS) realmFamilies.add(family);
  for (const wrapper of Object.values(WRAPPER_OF_PRIMITIVE)) {
    wrappers.add(wrapper);
    methodValues.add(wrapper);
  }
}
