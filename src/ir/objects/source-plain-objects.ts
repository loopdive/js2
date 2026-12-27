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
import type { RealmNeeds } from "../analysis/object-flow/realm-needs.js";
import {
  PRIMITIVE_OBJECT_CONSTRUCTORS,
  type PrimitiveObjectConstructor,
} from "../../runtime/contracts/primitive-object-constructors.js";
import { functionPrototypeSurvey } from "./function-prototypes.js";
import { hasArgumentsFrame, materializesStableArguments, resolvesToSourceBinding } from "../analysis/ast-scope.js";
import {
  asksArrayUnscopables,
  disposes,
  reserveIteratorDisposers,
  symbolKeyFacts,
  symbolMember,
  wellKnownSymbolRead,
  wellKnownSymbolsRead,
} from "./well-known-symbol-reads.js";
import { isIteratorKeyOrTypeof } from "../dynamic/dynamic-member-keys.js";
import { ts } from "../../ts-api.js";
import {
  delegatingFunction,
  isAsyncFunction,
  isAsyncGeneratorFunction,
  isSyncGeneratorFunction,
  suspendsAtAwait,
} from "../async/generator-selection.js";
import {
  isNonReferenceName,
  isStoreOnlyTarget,
  isStoreTarget,
  occurrenceIsWriteTarget,
  isTypePosition,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { setsLiteralPrototype } from "../../shared/property-key-fold.js";
import { everyYieldedValue } from "../analysis/carrier-expression.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { computedReadKey } from "../realm/realm-member-writes.js";
import { readsGlobalThisObject } from "../realm/builtin-global-binding.js";
import { isGlobalFunctionValueSite } from "../realm/global-function-values.js";
import { isImportCall } from "../modules/dynamic-imports.js";
import { importPhase } from "../../shared/import-calls.js";
import { isImportMeta } from "../../shared/new-target-reads.js";
import { borrowsArrayMethodForString } from "./borrowed-array-methods.js";
import {
  holdsDisposableStacks,
  holdsIteratorFamily,
  namesUnheldSymbol,
  type ProgramObjects,
} from "../program/dynamic-value-kinds.js";
import { ITERATOR_STATICS } from "../../shared/contracts/iterator-members.js";
import { ASYNC_CONTEXT_ENTRY, TRACK_REJECTIONS_ENTRY } from "../../shared/contracts/promise-members.js";
import { AGENT_ENTRIES } from "../../shared/contracts/agent-entries.js";
import {
  nativeObjectStaticCall,
  objectTagCallReceiver,
  realmReceiverRead,
  type RealmGlobals,
  type SurveyedGlobals,
  numberStringFunctionCall,
} from "../realm/realm-static-call.js";
import { isNumberStringFunctionName } from "../../shared/contracts/realm-string-functions.js";
import {
  ITERATION_KINDS,
  BUILTIN_RUNG_NAMES,
  COLLECTION_DEFAULT_ITERATION,
  COLLECTION_ITERATOR_KINDS,
  GLOBALS_HELD_UNSTORED,
  HELD_GLOBALS,
  HELD_OBJECT_STATICS,
  isGatedIteratorName,
  isLazyIteratorName,
  PROTOTYPE_METHOD_NAMES,
  VALUE_BUILTIN_NAMES,
  NATIVE_STRING_METHOD_NAMES,
  OBJECT_OF_PRIMITIVE,
  heldWithObjectFamily,
  objectPrototypeConversion,
  isNativeStringStatic,
  realmConstructorId,
  VALUE_CONSTRUCTORS,
  type RealmConstructor,
  realmObjectOf,
  ERROR_FUNCTION_NAMES,
  familiesOfMethodValue,
  heldGlobalFunction,
  type NativeStringStatic,
  type RealmFamily,
  realmStringKeys,
  type RealmObject,
  IMMUTABLE_BUFFER_METHODS,
  MAX_BYTE_LENGTH_KEY,
  holdsWaiters,
} from "../program/builtin-prototype-keys.js";
import { MAP_GROUP_BY, SET_ALGEBRA_METHODS } from "../../shared/contracts/keyed-collections.js";
import {
  rootFamiliesRead,
  rootFamiliesTaken,
  takenKey,
  takesConstructorValue,
  wrappersRead,
  type MemberAccess,
  type MemberKey,
} from "./inherited-member-reads.js";
import { isSuperProperty } from "./super-syntax.js";
import { ERROR_PREPARE_STACK_TRACE, ERROR_STACK } from "../../runtime/contracts/realm-error-family.js";
import { PROTO_KEY } from "../../runtime/contracts/program-accessors.js";
import { reachableSymbols } from "./reachable-symbols.js";
import { regexpLegacySurvey } from "./regexp-legacy-survey.js";
import type { WellKnownSymbolName } from "../../runtime/contracts/well-known-symbols.js";
import {
  DESCRIPTOR_READ,
  DESCRIPTORS_READ,
  isInertIntrinsicUse,
  isObjectConstructor,
  sourceLetsIntrinsicEscape,
} from "../../shared/intrinsic-prototype-writes.js";
import {
  GLOBAL_FUNCTION_IDS,
  accessesBigIntElement,
  OBJECT_STATIC_NAMES,
  isNativeNumberDecimalFormatMethod,
  isStringHtmlMethod,
  REGEXP_COMPILE_METHOD,
  REGEXP_ACCESSORS,
  REGEXP_EXEC_METHOD,
  type NativeWrapperConstructor,
} from "../../runtime/contracts/native-realm-catalog.js";
import { builtinMethodName } from "../../runtime/contracts/method-aliases.js";
import { KEYED_COMBINATORS } from "../../shared/contracts/promise-members.js";
import { readsCatchPayload } from "../bindings/catch-payload.js";
import { makesRealms } from "../realm/realm-entry.js";
import { emulatesUndefined } from "../realm/undefined-emulation-entry.js";
import { isAssignmentPatternPart } from "../bindings/assignment-patterns.js";
import { copiesDataProperties, destructuring, takenPropertyName } from "../bindings/destructuring-pattern-shape.js";
import { OWN_KEY_LISTS, ownKeyListOf } from "../runtime/contracts/manifest.js";
import { hasSpreadArgument } from "../functions/counted-arguments.js";
import { isFunctionLocalDeclaration } from "../functions/function-declaration-values.js";
import { classHeritage, isClassDefinition } from "../../shared/class-syntax.js";
import { planTopLevelThis, type TopLevelThisPlan } from "../functions/this-binding.js";
import { REGEXP_STRING_METHODS } from "../regexp/regexp-pattern-operands.js";
import { isNameOrText, exactKey, keyValues, memberKeyOf } from "./key-values.js";
import { namesFunction } from "../../shared/named-evaluation.js";
import { namesOnlyVariable } from "./variable-names.js";
import { iteratesArgument, iteratesStringAt, iteratesValue, namesIteratingStatic } from "./iterated-values.js";
import { newTargetSurvey } from "./new-target-survey.js";
import { isObjectLiteralMethod } from "./ordinary-object-closure-signatures.js";
import { unspelledBuiltinNames } from "./renamed-builtin-names.js";

/** Unlike a normal member call, super passes the resolved value to a different receiver.
 * A computed key may select any method available on the realm root. */
function retainSuperMethods(
  member: string | undefined,
  families: Set<RealmFamily>,
  names: Set<string>,
  values: Set<string>,
): void {
  families.add("object");
  for (const name of member === undefined
    ? [...BUILTIN_RUNG_NAMES.methods, ...BUILTIN_RUNG_NAMES.conversions]
    : [member]) {
    if (PROTOTYPE_METHOD_NAMES.has(name)) names.add(name);
    if (VALUE_BUILTIN_NAMES.has(name)) values.add(name);
  }
}

/**
 * (#8686) Whether `node` names a `stack` property: a read, a write or a query of an error's reaches Error.prototype's
 * accessor. A variable of that name (`var stack = new DisposableStack()`) does so only in a `with`. (#8927) Or names
 * `captureStackTrace` or `prepareStackTrace`, called, read or set.
 */
const spellsErrorFunction = (node: ts.Identifier | ts.StringLiteralLike): boolean =>
  ERROR_FUNCTION_NAMES.has(node.text) &&
  (ts.isStringLiteralLike(node) ||
    ts.isShorthandPropertyAssignment(node.parent) ||
    (ts.isBindingElement(node.parent) && node.parent.propertyName === node) ||
    (isNonReferenceName(node) && !ts.isVariableDeclaration(node.parent)) ||
    ts.findAncestor(node, ts.isWithStatement) !== undefined);

/**
 * Whether `node` may name Object.prototype's `__proto__`: any but the name of a literal's `__proto__: value`. (#9155) A
 * read of it may answer the root, and a primitive's goes through it.
 */
const spellsProtoAccessor = (node: ts.Identifier | ts.StringLiteralLike): boolean =>
  node.text === PROTO_KEY && (!setsLiteralPrototype(node.parent) || isAssignmentPatternPart(node.parent.parent));

const CONSTRUCTOR_NAMES: ReadonlySet<string> = new Set(VALUE_CONSTRUCTORS.map(({ name }) => name));

/** A direct member call or definition does not take the method as a value; an assignment pattern's element does. */
const isCalledOrDefinedMember = (node: ts.Node): boolean => {
  const access = node.parent;
  if (ts.isPropertyAssignment(access) || ts.isMethodDeclaration(access))
    return access.name === node && !isAssignmentPatternPart(access.parent);
  if (!ts.isPropertyAccessExpression(access) || access.name !== node) return false;
  const site = access.parent;
  return (
    (ts.isCallExpression(site) && site.expression === access && !hasSpreadArgument(site)) ||
    (ts.isBinaryExpression(site) && site.left === access && site.operatorToken.kind === ts.SyntaxKind.EqualsToken)
  );
};

/**
 * (#8347) Whether the `replace` member `access` may be called with a function replacement: any use but a call of it
 * whose second argument is absent or a string literal. A RegExp replace passes that function the captures as an
 * argument list; without the RegExp family no search value is a RegExp.
 */
const mayReplaceWithFunction = (access: MemberAccess): boolean => {
  const call = access.parent;
  if (!ts.isCallExpression(call) || call.expression !== access) return true;
  const replacement = call.arguments[1];
  return replacement !== undefined && !ts.isStringLiteralLike(replacement);
};

const takesReplacement = (method: string): boolean => method === "replace" || method === "replaceAll";

/** What the spelling of a method's name alone makes a program hold: `note` adds the families of its answer. */
function methodNameSurvey(families: Set<RealmFamily>) {
  const ofPrototypes = new Set<string>();
  const stringStatics = new Set<NativeStringStatic>();
  let rawJson = false;
  let recompilesRegExp = false;
  const ofRegExp = new Set<string>();
  const ofRegExpSteps = new Set<WellKnownSymbolName>();
  let shadowsRegExp = false;
  const regexpLegacy = regexpLegacySurvey();
  const iteratorTexts = new Set<string>();
  return {
    ofPrototypes,
    regexpLegacy,
    /** (#9741) The texts that name an iterator's gated method, which a computed key may be. */
    iteratorTexts,
    stringStatics,
    rawJson: () => rawJson,
    recompilesRegExp: () => recompilesRegExp,
    /** The String methods that make a RegExp of their argument, and `exec`. */
    ofRegExp,
    /** (#9774) The symbols of the RegExp methods whose steps `replace`, `replaceAll` and `split` may run. */
    ofRegExpSteps,
    /** (#9774) Whether a RegExp may have an `exec` or a flag of the program's ({@link shadowsRegExpProtocol}). */
    shadowsRegExp: () => shadowsRegExp,
    /** {@link note} of a name in the source, whose place tells more. */
    noteNode(node: ts.Identifier | ts.StringLiteralLike) {
      this.note(node.text);
      regexpLegacy.note(node);
      shadowsRegExp ||= shadowsRegExpProtocol(node);
      if (ts.isStringLiteralLike(node) && isGatedIteratorName(node.text)) iteratorTexts.add(node.text);
    },
    note(name: string) {
      if (PROTOTYPE_METHOD_NAMES.has(name) || isNativeNumberDecimalFormatMethod(name)) ofPrototypes.add(name);
      if (isNativeStringStatic(name)) stringStatics.add(name);
      rawJson ||= name === "rawJSON";
      recompilesRegExp ||= name === REGEXP_COMPILE_METHOD;
      if (REGEXP_STRING_METHODS.has(name) || name === REGEXP_EXEC_METHOD) ofRegExp.add(name);
      if (takesReplacement(name)) ofRegExpSteps.add("replace");
      if (name === "split") {
        ofRegExpSteps.add(name);
        families.add("array"); // (#8500) its answer
      }
      if (accessesBigIntElement(name)) families.add("bigint");
      if (name === "getPrototypeOf") families.add("object"); // (#8523) its answer may be the root
      if (name === "waitAsync") families.add("promise"); // (#8846) its answer's `value`
    },
  };
}

/** The methods GetIterator and IteratorStep call for an array. */
const ARRAY_ITERATION = ["values", "next"] as const;

/** {@link ARRAY_ITERATION}, and the method RegExpExec calls for a RegExp. */
const CALLED_BY_BUILTINS = [...ARRAY_ITERATION, REGEXP_EXEC_METHOD] as const;

/**
 * A function name takes no method value. Keep the existing spelling-based
 * reservation when a computed or reflective read can recover the same method.
 * Defer the decision until all files and their realm families are known.
 */
function methodValueSurvey(sourceFiles: readonly ts.SourceFile[]) {
  const reads = new Set<string>();
  const bindings = new Set<string>();
  let reflective = false;
  // (#8781) Where the program makes realms, a member call, a `new` or an `instanceof` can reach another realm's built-in,
  // which only the realm's built-in caller and `new` of a value answer, and those only for a built-in they hold as a
  // value: a member call takes the method, a constructor's name holds it, and @@hasInstance counts as read.
  const crossRealm = makesRealms(sourceFiles);
  return {
    crossRealm,
    note(node: ts.Identifier | ts.StringLiteralLike) {
      if (spellsErrorFunction(node) || spellsProtoAccessor(node)) reads.add(node.text);
      const text = builtinMethodName(node.text);
      reflective ||= text === "Reflect" || isDescriptorRead(text);
      const named = VALUE_BUILTIN_NAMES.has(text) || (crossRealm && CONSTRUCTOR_NAMES.has(text));
      // A call by an older name (`text.trimLeft()`) takes the method as a value: only the newer name has a direct call.
      const isOlderName = text !== node.text;
      if (!named || (!crossRealm && !isOlderName && isCalledOrDefinedMember(node))) return;
      // `{ at = () => 1 }` names the function and takes the member.
      if (namesFunction(node) && takenPropertyName(node.parent) !== node) bindings.add(text);
      else reads.add(text);
    },
    /** Whether the source reads `name` as a value; {@link reserve} decides which of these reads may answer a built-in. */
    reads: (name: string): boolean => reads.has(name),
    noteRenamed: (name: string) => void reads.add(name),
    /** (#9343) `Reflect[name]` and (#9738) `String.prototype[name]`, where `node` is read, may be any method there. */
    noteComputed({ object, ctor, member }: RealmRead, node: ts.Node) {
      const names =
        object?.methods ?? (ctor && member === "prototype" ? realmStringKeys(`%${ctor.name}.prototype%`) : undefined);
      if (names && readsUnknownName(object ? node : node.parent)) for (const name of names) reads.add(name);
    },
    reserve(values: Set<string>, families: Set<RealmFamily>, indirect: boolean) {
      // (#8686) An error whose `stack` the source names may be caught, or be the reason of a rejected promise.
      if (reads.has(ERROR_STACK) && (families.has("promise") || sourceFiles.some(readsCatchPayload)))
        families.add("error");
      if (indirect || reflective) for (const name of bindings) reads.add(name);
      // (#8781) Another realm's built-in that iterates an array of this one (`new other.Map([[1, 2]])`) calls this
      // realm's %Array.prototype.values% and its iterator's `next` through the built-in caller, as `Symbol.split` of this
      // realm calls the `exec` of a species' RegExp of another.
      if (crossRealm) for (const name of CALLED_BY_BUILTINS) reads.add(name);
      // (#10058) A Date of another realm has that realm's @@toPrimitive, which the lookup finds and a comparison with this
      // realm's Date.prototype does not.
      if (crossRealm && families.has("date")) families.add("symbol");
      for (const name of reads) {
        const owners = familiesOfMethodValue(name);
        if (owners.length === 0 || owners.some((family) => families.has(family))) values.add(name);
      }
    },
  };
}

/**
 * How a read of a realm constructor obtains an object of it: (#7561) `new X(…)` and `X.prototype` do at the read
 * (`site`); (#8142) `X` read as a value (`[].map(String)`) is called or constructed through that value. (#8659) Either
 * use reaches the prototype of BigInt and Symbol, whose wrappers no `new` makes.
 */
function constructorUse(node: ts.Identifier, member: string | undefined): "value" | "site" | undefined {
  if (
    !isInertIntrinsicUse(node) ||
    isInWithBody(node, true) || // read off the global object, past the statement's
    BUILTIN_RUNG_NAMES.call.some((name) => name === member)
  )
    return "value";
  const access = node.parent;
  if (member === "prototype" && mayReadConstructor(access)) return "value";
  return (ts.isNewExpression(access) && access.expression === node) || member === "prototype" ? "site" : undefined;
}

/** (#9738) Whether `constructor`, by its name or a computed key, may be read off the prototype `object`: the constructor itself. */
function mayReadConstructor(object: ts.Node): boolean {
  const access = object.parent;
  if (!ts.isPropertyAccessExpression(access) && !ts.isElementAccessExpression(access)) return false;
  return (access.expression === object && memberKeyOf(access)?.text === "constructor") || readsUnknownName(object);
}

/** Whether a member of `object` is read by a computed key that may be any name: a number or `Symbol.iterator` is none. */
function readsUnknownName(object: ts.Node): boolean {
  const key = computedReadKey(object.parent);
  if (key === undefined || key === object || ts.isStringLiteralLike(key)) return false;
  return !ts.isNumericLiteral(key) && symbolMember(key) === undefined;
}

/** (#8812) Whether `node` is the object of a member written or deleted there (`Object.extend = f`, `(Math).pow = f`). */
function isWrittenObject(node: ts.Identifier): boolean {
  const use = outermostParenthesized(node);
  const access = use.parent;
  return (
    (ts.isPropertyAccessExpression(access) || ts.isElementAccessExpression(access)) &&
    access.expression === use &&
    occurrenceIsWriteTarget(access)
  );
}

/**
 * (#8572) Whether `node` may read a global function the realm holds, other than to call it (planned without its value):
 * its global name or, (#8928) for the two `Number` holds as well, any other spelling of theirs.
 */
function readsHeldGlobalFunction(node: ts.Node, globals: RealmGlobals): boolean {
  if (ts.isStringLiteralLike(node)) return isNumberStringFunctionName(node.text);
  if (!ts.isIdentifier(node) || heldGlobalFunction(node.text) === undefined) return false;
  if (isNonReferenceName(node)) {
    const call = node.parent.parent;
    const planned =
      ts.isCallExpression(call) && numberStringFunctionCall(call, globals.foldsBuiltinMember) !== undefined;
    return isNumberStringFunctionName(node.text) && !planned;
  }
  const call = node.parent;
  const planned =
    ts.isCallExpression(call) &&
    call.expression === node &&
    call.questionDotToken === undefined &&
    !call.arguments.some(ts.isSpreadElement);
  return !planned && globals.isPristineGlobal(node);
}

/** (#8167) Whether the class has a heritage other than `null`. */
const derives = (node: ts.ClassLikeDeclaration): boolean =>
  (classHeritage(node)?.kind ?? ts.SyntaxKind.NullKeyword) !== ts.SyntaxKind.NullKeyword;

/** A call or a `new` whose argument list has a spread (`array-accumulation.ts`). */
const spreadsArguments = (node: ts.Node): boolean =>
  (ts.isCallExpression(node) || ts.isNewExpression(node)) && hasSpreadArgument(node);

/** (#9343) Whether `node` is a for-in over a value that may be a string, whose String object it walks (`dynamicForInObject`). */
const walksString = (node: ts.Node, mayBeString: ProgramLane["iteratesAsString"]): boolean =>
  ts.isForInStatement(node) && mayBeString?.(node.expression) === true;

const PLAIN_KEY_METHODS: readonly string[] = ["toExponential", "normalize"];

/**
 * (#8588) An Annex B HTML method name or one of {@link PLAIN_KEY_METHODS} is common as a plain key: the member `name` names, written
 * plainly or resolved by the checker to the program's own property (`declaresMember`), is no String or Number method.
 */
function namesOwnKey(name: MemberKey, declaresMember: ProgramLane["declaresMember"]): boolean {
  const access = name.parent;
  return (
    (isStringHtmlMethod(name.text) || PLAIN_KEY_METHODS.includes(name.text)) &&
    ((ts.isPropertyAccessExpression(access) && access.name === name) ||
      (ts.isElementAccessExpression(access) && access.argumentExpression === name)) &&
    (isStoreOnlyTarget(access) || declaresMember?.(name) === true)
  );
}

/**
 * (#9085) The String method `node`, an element of an object pattern, takes off a value that may be a string by its
 * type, a union with one included: `const { replace } = ""`. Off a value of unknown type it takes none: `{ match }` is a
 * common option, and the RegExp family is large.
 */
function takenStringMethod(node: ts.Node, stringTyped: ProgramLane["stringTyped"]): string | undefined {
  const key = takenKey(node);
  if (key === undefined || !NATIVE_STRING_METHOD_NAMES.has(key)) return undefined;
  const taken = destructuring(node.parent.parent);
  return taken && stringTyped?.(taken.value) === true ? key : undefined;
}

/** (#9090, #9244) Whether `node` reads a conversion method or `constructor` by its bare name, which the global object inherits. */
const namesInheritedGlobal = (node: ts.Node): boolean =>
  ts.isIdentifier(node) &&
  heldWithObjectFamily(node.text) &&
  !ts.isImportSpecifier(node.parent) &&
  !ts.isExportSpecifier(node.parent) &&
  !isNonReferenceName(node) &&
  !resolvesToSourceBinding(node);

/**
 * (#8692) Whether `node` may name the option `maxByteLength` of an object: any spelling of it (within a string literal,
 * which JSON.parse may read, too) but the read of a member, a buffer's getter.
 */
function namesLengthOption(node: ts.Node): boolean {
  if (ts.isStringLiteralLike(node)) return node.text.includes(MAX_BYTE_LENGTH_KEY);
  if (!ts.isIdentifier(node) || node.text !== MAX_BYTE_LENGTH_KEY) return false;
  const access = node.parent;
  return !ts.isPropertyAccessExpression(access) || access.name !== node || isStoreTarget(access);
}

/** (#9757) Whether `node` is a text that is not composed, or holds a mark that may join one (`spellsDecomposed`). */
const spellsDecomposedText = (node: ts.Node): boolean =>
  (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) &&
  (/\p{M}/u.test(node.text) || node.text !== node.text.normalize());

/** The facts that one spelling anywhere in the source settles. */
function spelledFacts() {
  let resizableBuffers = false;
  let spellsDecomposed = false;
  return {
    visit: (node: ts.Node): void => {
      resizableBuffers ||= namesLengthOption(node);
      spellsDecomposed ||= spellsDecomposedText(node);
    },
    facts: () => ({ resizableBuffers, spellsDecomposed }),
  };
}

const isIterationKind = (name: string): boolean => ITERATION_KINDS.some((kind) => kind === name);

/** The name or string may be the key of a built-in's member: it names no variable, nor a key of the program's own. */
const mayNameBuiltinMember = (
  node: ts.Node,
  declaresMember: ProgramLane["declaresMember"],
): node is ts.Identifier | ts.StringLiteralLike =>
  isNameOrText(node) && !namesOnlyVariable(node) && !namesOwnKey(node, declaresMember);

/** What `programObjects` reads of the program's lane, each documented there. */
export interface ProgramLane {
  readonly codeStrictness?: (node: ts.Node) => boolean;
  readonly generatorObjects?: boolean;
  readonly stringTyped?: (node: ts.Expression) => boolean;
  /** (#9010) Whether an iterated value, the one a pattern takes apart, (#9345) a method's receiver or (#10181) what a for-in walks may be a string: by its type, or for want of one. */
  readonly iteratesAsString?: (node: ts.Expression | ts.ArrayBindingPattern) => boolean;
  /**
   * (#8537) Tells the functions whose body takes the place of their call: the program creates no value for them.
   * `holdsBigInts` says whether it holds the realm's BigInt family.
   */
  readonly inPlaceFunctions?: (holdsBigInts: boolean) => (fn: ts.Node) => boolean;
  readonly declaresMember?: (name: ts.Node) => boolean;
  readonly globalNames?: "all" | ReadonlySet<string>;
  /** (#9654) The built-ins the global object stores by name (`GlobalNamesByKey.stored`). */
  readonly storedGlobals?: ReadonlySet<string>;
  readonly mayReadRoot?: (name: MemberKey) => boolean;
  readonly moduleNamespaces?: boolean;
  /** (#9021) Code that is not supported throws an Error. */
  readonly throwsErrors?: boolean;
  /** (#9157) `ProgramObjects.isCommand`. */
  readonly isCommand?: boolean;
  /** (#9257) The program returns to its host instead of waiting: `ProgramObjects.yieldsToHost` where it has waiters. */
  readonly yieldsToHost?: boolean;
  readonly onlyRegExpPatterns?: () => boolean;
  readonly mayReadIteratorMember?: (name: ts.Node) => boolean;
  /** (#9999) What the analysis of the whole program rules out, where there is one. */
  readonly needs?: RealmNeeds;
  /** (#9167) The wrappers of the primitives a receiver may be; without it all of them. */
  readonly wrappersOf?: (access: MemberAccess) => readonly NativeWrapperConstructor[];
}

const NO_NAMES: ReadonlySet<string> = new Set();

/** (#9999) What is directly under `node` and may run: of a dead function its computed name and its decorators. */
function forEachPart(node: ts.Node, needs: RealmNeeds | undefined, visit: (node: ts.Node) => void): void {
  if (!ts.isFunctionLike(node) || !needs?.neverRuns(node)) {
    ts.forEachChild(node, visit);
    return;
  }
  const { name, modifiers } = node as ts.MethodDeclaration;
  if (name) visit(name);
  modifiers?.forEach(visit);
}

/** (#8361, #9999) Whether `read`, of the member `key`, may give a method of an iterator. */
const mayReadIteratorMember = (lane: ProgramLane, read: MemberAccess, key: ts.Node): boolean =>
  lane.needs?.mayBeIterator(read.expression) !== false && lane.mayReadIteratorMember?.(key) !== false;

/** (#8139) A `yield*` of a sync generator. */
function isSyncDelegation(node: ts.Node): boolean {
  const fn = delegatingFunction(node);
  return fn !== undefined && isSyncGeneratorFunction(fn);
}

/** A function or (#7840) a class whose value may own a `prototype` object. An async function counts too, though it has none. */
const mayOwnPrototype = (node: ts.Node): boolean =>
  ts.isFunctionExpression(node) || isFunctionLocalDeclaration(node) || isClassDefinition(node);

/** The literals of a presence test (`"valueOf" in o`) that can only ask for conversion methods of Object.prototype. */
function conversionPresenceTest(node: ts.Node): readonly ts.Node[] | undefined {
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.InKeyword) return undefined;
  const keys: ts.Node[] = [];
  const known = everyYieldedValue(node.left, (operand) => {
    const key = skipOuterExpressions(operand);
    if (!ts.isStringLiteralLike(key) || objectPrototypeConversion(key.text) === undefined) return false;
    keys.push(key);
    return true;
  });
  return known ? keys : undefined;
}

/**
 * (#8784) `delete o.toString` and the root's other conversion methods. `o` can be the root, reached through a chain
 * (`Object.getPrototypeOf({})`): only a root that holds the method can lose it.
 */
function deletesRootConversion(node: ts.Node): boolean {
  const key = deletedKey(node);
  return key !== undefined && objectPrototypeConversion(key) !== undefined;
}

/** The key `node` deletes, where it is a deletion of a member by a key known at compile time. */
function deletedKey(node: ts.Node): string | undefined {
  if (!ts.isDeleteExpression(node)) return undefined;
  const target = skipOuterExpressions(node.expression);
  if (ts.isPropertyAccessExpression(target)) return target.name.text;
  return ts.isElementAccessExpression(target) ? exactKey(keyValues(target.argumentExpression)) : undefined;
}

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

/** (#8651) The descriptor reads of `Object`: of one key, or of every own key. */
const isDescriptorRead = (name: string | undefined): boolean => name === DESCRIPTOR_READ || name === DESCRIPTORS_READ;
/** (#8725) The Object.prototype methods that answer an accessor's getter or setter itself. */
const LOOKUP_METHODS = ["__lookupGetter__", "__lookupSetter__"];

/** The values a program that holds Object.prototype may take from it with no text that names them there. */
function reserveRootValues(values: Set<string>, callsObject: boolean, listsOwnKeys: boolean): void {
  // (#8249) A with call resolves the callee as a value, and `Object.prototype.constructor` is `Object`.
  if (callsObject) values.add("Object");
  // (#9856) A copy of all own keys to another object calls the setter of `__proto__`.
  if (listsOwnKeys) values.add(PROTO_KEY);
}

/** (#8370, #8507, #8651) The statics of `Object` that walk a list of own keys without answering it. */
const OWN_KEY_WALKS: ReadonlySet<string | undefined> = new Set(["assign", "entries", DESCRIPTORS_READ, "values"]);
/** Whether `Object.<name>` makes a realm array: of own keys, as its answer or to walk them, or (#8582) of each group. */
const makesRealmArray = (name: string | undefined): boolean =>
  ownKeyListOf("Object", name) !== undefined || OWN_KEY_WALKS.has(name) || name === "groupBy";

/**
 * (#8157) Whether a node reads a property descriptor: a folded `Object.getOwnPropertyDescriptor(s)` call, or Reflect's
 * read as that member or as a value. Object's static read by name or through an escape is in `staticValues`.
 */
function readsDescriptor(
  objectStatic: string | undefined,
  read: { readonly object?: RealmObject; readonly member?: string } | undefined,
): boolean {
  return (
    isDescriptorRead(objectStatic) ||
    (read?.object?.family === "reflect" && (read.member === undefined || read.member === DESCRIPTOR_READ))
  );
}

/** (#7979) The members of Reflect that read their argument list through the built-in caller. */
const takesArgumentList = (member: string): boolean => member === "apply" || member === "construct";

/** Whether `read` names a member of Reflect that `reaches` holds for, or reads Reflect as a value, which may reach any. */
const mayReadReflect = (
  read: { readonly object?: RealmObject; readonly member?: string } | undefined,
  reaches: (member: string) => boolean,
): boolean => read?.object?.family === "reflect" && (read.member === undefined || reaches(read.member));

/** The families whose objects an operation of another family reads or makes; a row may imply a later one. */
const IMPLIED_FAMILIES: readonly (readonly [family: RealmFamily, ...implied: RealmFamily[]])[] = [
  ["bigintArray", "typedArray", "bigint"], // its elements
  ["atomics", "typedArray"], // every function validates one
  ["sharedBuffer", "buffer"],
  ["typedArray", "buffer", "array"],
  // [[Call]] and [[Construct]] trap argument lists; a protocol's key, as @@species; the conversion methods it forwards to
  ["proxy", "array", "symbol", "object"],
];

/**
 * A live global function value (`parseInt` not called, or replaced by a write) needs the function carrier even when no
 * constructor is named.
 */
function readsGlobalFunctionValue(node: ts.Node, globals: SurveyedGlobals): boolean {
  return (
    ts.isIdentifier(node) &&
    !isNonReferenceName(node) &&
    (globals.replacesFunction(node.text) || (isGlobalFunctionValueSite(node) && globals.isPristineGlobal(node)))
  );
}

/**
 * The realm family whose value `node`'s syntax makes: (#7579) an array literal makes an array, as `Array(…)` does, and
 * (#8383) a rest parameter, (#9999) or the rest in a pattern; (#8217) a tagged template hands its tag two; (#8334) an
 * object spread or an object rest element lists its source's own keys in one; (#8335) a BigInt literal makes a BigInt, as
 * `BigInt(…)` does, and a RegExp literal a RegExp; (#8591) a resource declaration reads the method at `Symbol.dispose` or
 * `Symbol.asyncDispose`; (#8213) a global function read as a value is a function.
 */
function writtenFamily(
  node: ts.Node,
  globals: SurveyedGlobals,
): "array" | "bigint" | "function" | "regexp" | "symbol" | undefined {
  if (ts.isBigIntLiteral(node)) return "bigint";
  if (ts.isRegularExpressionLiteral(node)) return "regexp";
  if (disposes(node)) return "symbol";
  if (readsGlobalFunctionValue(node, globals)) return "function";
  const makesArray =
    ts.isArrayLiteralExpression(node) ||
    ts.isTaggedTemplateExpression(node) ||
    ((ts.isParameter(node) || ts.isBindingElement(node)) && node.dotDotDotToken !== undefined) ||
    copiesDataProperties(node);
  return makesArray ? "array" : undefined;
}

/** {@link writtenFamily}, and the family of the global functions where `node` reads one as a value. */
function writtenFamilies(node: ts.Node, globals: SurveyedGlobals): readonly RealmFamily[] {
  const written = writtenFamily(node, globals);
  const families: readonly RealmFamily[] = written === undefined ? [] : [written];
  return written === "function" || readsHeldGlobalFunction(node, globals) ? [...families, "globalFunction"] : families;
}

/** The families whose members `node` reaches without a constructor's name: off a chain, a pattern or a `with` object. */
function familiesReached(node: ts.Node): readonly RealmFamily[] {
  const reachesRoot = deletesRootConversion(node) || namesInheritedGlobal(node);
  return [
    ...(reachesRoot ? (["object"] as const) : []),
    ...rootFamiliesTaken(node),
    ...(asksArrayUnscopables(node) ? (["symbol"] as const) : []),
  ];
}

/** Whether evaluating `node` makes a function value. */
const makesFunction = (node: ts.Node): boolean =>
  mayOwnPrototype(node) || ts.isArrowFunction(node) || ts.isAccessor(node) || isObjectLiteralMethod(node);

/** (#8537) The functions of `made` that the program creates a value for: all but those in place. */
const functionsCreated = (made: readonly ts.Node[], isInPlace?: (fn: ts.Node) => boolean): readonly ts.Node[] =>
  isInPlace ? made.filter((fn) => !isInPlace(fn)) : made;

/** The families of the realm objects that the program reads, and what a family held so far brings with it. */
function reserveObjectFamilies(
  realmFamilies: Set<RealmFamily>,
  realmObjects: ReadonlySet<RealmObject>,
  memberNames: ReadonlySet<string>,
  globalObject: boolean,
): void {
  // (#8213) A global function's value may be reached through an alias of the global object.
  if (globalObject && [...GLOBAL_FUNCTION_IDS.keys()].some((name) => memberNames.has(name)))
    realmFamilies.add("function").add("globalFunction");
  for (const { family, modelled } of realmObjects)
    if (modelled === undefined || modelled.some((name) => memberNames.has(name))) realmFamilies.add(family);
  for (const [family, ...implied] of IMPLIED_FAMILIES)
    if (realmFamilies.has(family)) implied.forEach((name) => realmFamilies.add(name));
}

/** Holds the wrapper prototypes that the program reads through a primitive receiver, without making a wrapper object. */
function holdReadWrappers(
  wrappers: Set<PrimitiveObjectConstructor>,
  realmFamilies: Set<RealmFamily>,
  runsStringMethods: boolean,
  readPrimitives: Iterable<PrimitiveObjectConstructor>,
): void {
  // (#7661) A String method the realm runs, and (#8129) a String iterator (where the source may iterate a string or
  // read its @@iterator), needs String.prototype held, but makes no String object.
  if (runsStringMethods) holdWrapper(wrappers, realmFamilies, "String");
  // (#7007) `toFixed` / `toPrecision` read as a member are looked up on the live Number.prototype, (#9167) and
  // `toString` / `valueOf` / `constructor` on the prototype of each primitive the receiver may be.
  for (const wrapper of readPrimitives) holdWrapper(wrappers, realmFamilies, wrapper);
}

/** Whether `node` reads `Symbol` other than as the proven `Symbol.iterator` key or in `typeof Symbol`, which are folded. */
const namesSymbolValue = (node: ts.Node, isolatedSymbolBinding: (node: ts.Identifier) => boolean): boolean =>
  ts.isIdentifier(node) &&
  node.text === "Symbol" &&
  !isNonReferenceName(node) &&
  !(isIteratorKeyOrTypeof(node) && isolatedSymbolBinding(node));

/** Whether `node` names a String method the realm runs, on a receiver that may not declare the name itself. */
const namesStringMethod = (node: ts.Node, declaresMember: ProgramLane["declaresMember"]): boolean =>
  ts.isPropertyAccessExpression(node) &&
  NATIVE_STRING_METHOD_NAMES.has(node.name.text) &&
  !namesOwnKey(node.name, declaresMember);

/** (#10122) Whether the program names the bytes of a shared buffer, or takes some by their name. */
const namesSharedBytes = (identifiers: ReadonlySet<string>): boolean =>
  [AGENT_ENTRIES.sharedBufferName, AGENT_ENTRIES.sharedBufferNamed].some((name) => identifiers.has(name));

/** What the `identifiers` and `families` of a program say about how its agent runs. */
const entryFacts = (
  sourceFiles: readonly ts.SourceFile[],
  identifiers: ReadonlySet<string>,
  families: ReadonlySet<RealmFamily>,
  { isCommand = false, moduleNamespaces = false, yieldsToHost = false }: ProgramLane,
) => {
  const sharesBytes = namesSharedBytes(identifiers);
  return whereTrue({
    isCommand,
    moduleNamespaces,
    schedulesAgents: identifiers.has(AGENT_ENTRIES.scheduler),
    cannotBlock: identifiers.has(AGENT_ENTRIES.cannotBlock),
    tracksRejections: identifiers.has(TRACK_REJECTIONS_ENTRY),
    carriesAsyncContext: identifiers.has(ASYNC_CONTEXT_ENTRY),
    emulatesUndefined: emulatesUndefined(identifiers, sourceFiles),
    sharesBytes,
    // A buffer of another program may grow.
    resizableBuffers: sharesBytes,
    // Its thread sleeps itself, so that a waiter of another one can wake it.
    yieldsToHost: yieldsToHost && !sharesBytes && (identifiers.has("queueMicrotask") || holdsWaiters(families)),
  });
};

/** A literal key calls a String method that takes a pattern too (`s["match"](…)`). */
const namesPatternMethod = (memberNames: ReadonlySet<string>): boolean =>
  [...REGEXP_STRING_METHODS].some((name) => memberNames.has(name));

/**
 * `readsDeclarationValue`: (#7354 F1b) a function declaration is read as a value (`function-declaration-values.ts`),
 * or (#7372 2a) an Annex B block function is made as one (`annexb-block-function-values.ts`).
 * Such a function, like a function expression or (#7840) a class, is a constructor whose `prototype` is an ordinary
 * object the source spells nowhere, so either one admits the object kind too. `readsScriptProperty`: (#7372 slice 3)
 * a bare name is a property of the global object (`script-var-properties.ts`), so the program reaches that object.
 * `lane.codeStrictness`: the program's code strictness. `lane.generatorObjects`: (#8038) a generator object is a realm
 * object (the native lane's frames), so a sync generator holds its own family and the parent of its constructor,
 * %Function%. `lane.stringTyped`: (#8129) whether
 * the checker types a value as a string (a String object too), whose method an object pattern takes, `lane.iteratesAsString`
 * (#9010) whether an iterated value may be one, which a String iterator iterates. `lane.declaresMember`:
 * (#8588) whether the checker resolves a member name to a property only the program declares. `lane.globalNames`:
 * the built-ins a read of the global object may answer as a value: (#8551) `"all"` where the program reads it by a key it
 * does not spell (`globalThis[name]`), (#8679) otherwise those it spells beside the object. `lane.mayReadRoot`:
 * (#8600) whether a member name may be Object.prototype's; without it every one may. `lane.wrappersOf`: (#9167) the
 * wrappers of the primitives a receiver may be; without it all. `lane.mayReadIteratorMember`:
 * (#8361) whether one may read an iterator's. `lane.moduleNamespaces`:
 * (#8162) whether the program holds a module namespace object, which has no prototype and a well-known symbol key,
 * neither of which the source spells.
 * `lane.onlyRegExpPatterns`: (#8496) the fact `ProgramObjects.onlyRegExpPatterns`, asked where a program names one of
 * their methods.
 */
export function programObjects(
  sourceFiles: readonly ts.SourceFile[],
  readsDeclarationValue: boolean,
  globals: SurveyedGlobals,
  topLevelThis: TopLevelThisPlan = planTopLevelThis(),
  isolatedSymbolBinding: (node: ts.Identifier) => boolean = () => false,
  readsScriptProperty: (node: ts.Identifier) => boolean = () => false,
  { globalNames = NO_NAMES, storedGlobals = NO_NAMES, ...lane }: ProgramLane = {},
): ProgramObjects {
  const readsGlobal = (name: string): boolean => globalNames === "all" || globalNames.has(name);
  let present = readsDeclarationValue;
  let functions = readsDeclarationValue;
  let namesSymbol = readsGlobal("Symbol");
  const methods = methodValueSurvey(sourceFiles);
  let iteratorKey = methods.crossRealm;
  const symbolKeys = new Set<WellKnownSymbolName>(methods.crossRealm ? ["hasInstance", "iterator"] : []);
  let delegatesYield = false;
  let derivedClasses = false;
  const methodValues = new Set<string>();
  const borrowsForString = () => borrowsArrayMethodForString(sourceFiles, lane.iteratesAsString);
  let computedRead = false;
  const spelled = spelledFacts();
  const identifiers = new Set<string>();
  let globalObject = false;
  let argumentsObjects = false;
  let deletes = false;
  let handsOnConstructor = false;
  let createsFromPrototype = false;
  let setsPrototypeOf = false;
  const realmObjects = new Set<RealmObject>();
  let parsesJson = readsGlobal("JSON");
  let argumentLists = readsGlobal("Reflect");
  let listsOwnKeys = argumentLists;
  let [replacesWithFunction, copiesProperties] = [false, false];
  // (#8162, #8582, #8990) A module namespace, the groups of `Object.groupBy` and an `import.meta` have no prototype.
  let rootless = lane.moduleNamespaces === true;
  let readsDescriptors = readsGlobal("Object") || readsGlobal("Reflect");
  let mathOwnProperties = readsGlobal("Math");
  let foldsObjectStatic = false;
  let readsObjectValue = readsGlobal("Object");
  let withEnvironment = false;
  const [memberNames, lazyIteratorNames] = [new Set<string>(), new Set<string>()];
  let [storesAccessor, namesArrayIterationKind] = [false, false];
  const iterableCollections = new Set<string>(COLLECTION_ITERATOR_KINDS.filter(readsGlobal));
  const globalConstructors = constructorsReadByName(sourceFiles, readsGlobal);
  let weakCollections = globalConstructors.some(isWeakCollection);
  const newTargets = newTargetSurvey(globalConstructors);
  const functionPrototypes = functionPrototypeSurvey(globalConstructors);
  let iterates = globalConstructors.some(iteratesArgument);
  let syncGenerators = false;
  let iteratesString = false;
  let readsString = readsGlobal("String");
  let conversionPresenceKeys: Set<ts.Node> | undefined;
  let callsStringMethods = false;
  const readPrimitives = new Set<NativeWrapperConstructor>();
  const realmFamilies = new Set<RealmFamily>();
  const methodNames = methodNameSurvey(realmFamilies);
  const wrappers = new Set<PrimitiveObjectConstructor>();
  const realmRead = realmReader(globals, isolatedSymbolBinding, () => {
    foldsObjectStatic = true;
  });
  const isFoldedTagName = foldedTagNameTest(globals);
  // (#7580) The statics a value read reaches by name (`Object.defineProperty` that is no folded call).
  const staticValues = new Set<string>();
  const madeFunctions: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    computedRead ||= computedReadKey(node) !== undefined;
    spelled.visit(node);
    if (ts.isIdentifier(node)) identifiers.add(node.text);
    argumentsObjects ||= materializesStableArguments(
      node,
      hasArgumentsFrame(node) && lane.codeStrictness?.(node) !== undefined,
    );
    callsStringMethods ||= namesStringMethod(node, lane.declaresMember) || walksString(node, lane.iteratesAsString);
    const read = ts.isIdentifier(node) ? realmRead(node) : undefined;
    const ctor = read?.ctor;
    if (ctor !== undefined) addFamilies(realmFamilies, ctor.family, read?.member);
    weakCollections ||= isWeakCollection(ctor);
    if (read !== undefined) methods.noteComputed(read, node);
    const use = ctor && constructorUse(node as ts.Identifier, read?.member);
    newTargets.note(node, ctor, use === "value");
    for (const name of COLLECTION_ITERATOR_KINDS) if (name === ctor?.name) iterableCollections.add(name);
    withEnvironment ||= ts.isWithStatement(node);
    iterates ||= iteratesValue(node);
    functions ||= disposes(node);
    iteratesString ||= iteratesStringAt(node, lane.iteratesAsString);
    const presenceKeys = conversionPresenceTest(node);
    if (presenceKeys !== undefined) {
      realmFamilies.add("object");
      for (const key of presenceKeys) (conversionPresenceKeys ??= new Set()).add(key);
    }
    readsString ||= ctor?.name === "String";
    parsesJson ||= mayParseJson(node, read);
    // (#8337) A spread uses the caller's list reader on a private array, (#8316) and the iterator protocol, noted below.
    const spreadCall = spreadsArguments(node);
    argumentLists ||= spreadCall || mayReadReflect(read, takesArgumentList);
    // (#8005) Reflect.ownKeys answers a realm array, (#8547) which holds a built-in's well-known symbols as values.
    listsOwnKeys ||= mayReadReflect(read, (member) => ownKeyListOf("Reflect", member) !== undefined);
    if (read?.object !== undefined) {
      realmObjects.add(read.object);
      // A reference to the pristine singleton needs its ordinary shape when it escapes, a different
      // property is observed, or the direct pow member is replaced.
      if (read.object.family === "math")
        mathOwnProperties ||= read.member !== "pow" || isWrittenObject(node as ts.Identifier);
    }
    for (const family of writtenFamilies(node, globals)) realmFamilies.add(family);
    if (lane.generatorObjects) {
      coroutineFamilies(node).forEach((family) => realmFamilies.add(family));
      syncGenerators ||= isSyncGeneratorFunction(node);
      delegatesYield ||= isSyncDelegation(node);
    }
    derivedClasses ||= ts.isClassLike(node) && derives(node);
    if (ctor !== undefined && use !== undefined) {
      if (ctor.family === "wrapper" || ctor.family === "symbol" || ctor.family === "bigint") wrappers.add(ctor.name);
      if (use === "value" && VALUE_CONSTRUCTORS.includes(ctor)) {
        methodValues.add(ctor.name);
        iterates ||= iteratesArgument(ctor);
      }
    }
    if (ctor?.family === "object") {
      readsObjectValue ||= !isInertIntrinsicUse(node as ts.Identifier) || isWrittenObject(node as ts.Identifier);
      objectWraps(node as ts.Identifier).forEach((kind) => wrappers.add(kind));
      if (read?.member !== undefined && OBJECT_STATIC_NAMES.includes(read.member)) staticValues.add(read.member);
    }
    const objectStatic = ts.isCallExpression(node) ? nativeObjectStaticCall(node, () => true)?.name : undefined;
    if (objectStatic === "assign" && mayAssignToString(node as ts.CallExpression)) wrappers.add("String");
    present ||= ts.isObjectLiteralExpression(node) || objectStatic !== undefined;
    if (spreadCall || makesRealmArray(objectStatic)) realmFamilies.add("array");
    rootless ||= objectStatic === "groupBy" || isImportMeta(node);
    copiesProperties ||= objectStatic === "assign" || copiesDataProperties(node);
    listsOwnKeys ||= objectStatic === DESCRIPTORS_READ;
    deletes ||= ts.isDeleteExpression(node);
    for (const family of familiesReached(node)) realmFamilies.add(family);
    createsFromPrototype ||= objectStatic === "create" || setsLiteralPrototype(node);
    functionPrototypes.note(node, objectStatic, use === "value" ? ctor : undefined);
    setsPrototypeOf ||= isNameOrText(node) && node.text === "setPrototypeOf";
    readsDescriptors ||= readsDescriptor(objectStatic, read);
    if (makesFunction(node)) madeFunctions.push(node);
    for (const name of wellKnownSymbolsRead(node)) symbolKeys.add(name);
    iteratorKey ||= spreadCall || symbolKeys.has("iterator");
    namesSymbol ||= namesSymbolValue(node, isolatedSymbolBinding);
    globalObject ||= readsGlobalObject(node, globals, topLevelThis, readsScriptProperty);
    const taken = takenStringMethod(node, lane.stringTyped);
    if (taken !== undefined) {
      memberNames.add(taken);
      callsStringMethods = true;
      replacesWithFunction ||= takesReplacement(taken);
    }
    const memberRead = ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) ? node : undefined;
    const memberKey = memberRead && memberKeyOf(memberRead);
    storesAccessor ||= memberRead !== undefined && storesIteratorAccessor(memberRead, memberKey?.text);
    if (isSuperProperty(node))
      retainSuperMethods(memberKey?.text, realmFamilies, methodNames.ofPrototypes, methodValues);
    if (memberRead && !(memberKey && isFoldedTagName(memberKey)))
      for (const wrapper of wrappersRead(memberRead, memberKey, lane.wrappersOf)) readPrimitives.add(wrapper);
    if (memberRead !== undefined && memberKey !== undefined) {
      const member = memberKey.text;
      memberNames.add(member);
      if (isGatedIteratorName(member) && mayReadIteratorMember(lane, memberRead, memberKey))
        lazyIteratorNames.add(member);
      replacesWithFunction ||= takesReplacement(member) && mayReplaceWithFunction(memberRead);
      if (isNativeNumberDecimalFormatMethod(member) && !namesOwnKey(memberKey, lane.declaresMember))
        readPrimitives.add("Number");
      if (!isFoldedTagName(memberKey) && !isStoreOnlyTarget(memberRead)) {
        for (const family of rootFamiliesRead(memberRead, memberKey, lane.mayReadRoot)) realmFamilies.add(family);
        handsOnConstructor ||= takesConstructorValue(memberRead, memberKey);
      }
      // (#8114) Object.keys, Object.values and Object.entries create no array iterator.
      namesArrayIterationKind ||=
        isIterationKind(member) && !isObjectConstructor(memberRead.expression, globals.isPristineGlobal);
    }
    if (mayNameBuiltinMember(node, lane.declaresMember) && !isFoldedTagName(node)) {
      methodNames.noteNode(node);
      if (!conversionPresenceKeys?.has(node)) methods.note(node);
    }
    forEachPart(node, lane.needs, visit);
  };
  sourceFiles.forEach(visit);
  reserveGlobalNames(readsGlobal, storedGlobals, realmFamilies, wrappers, methodValues);
  const passed = handsOnConstructor ? spelledConstructors(sourceFiles, ({ family }) => realmFamilies.has(family)) : [];
  for (const { name } of [...globalConstructors, ...passed]) methodValues.add(name);
  iterates ||= passed.some(iteratesArgument);
  listsOwnKeys ||= staticValues.has(DESCRIPTORS_READ);
  if (listsOwnKeys) realmFamilies.add("array").add("symbol");
  for (const name of unspelledBuiltinNames(sourceFiles, listsOwnKeys, realmFamilies.has("collection"))) {
    methodNames.note(name);
    memberNames.add(name);
    methods.noteRenamed(name);
    if (isLazyIteratorName(name)) lazyIteratorNames.add(name);
    namesArrayIterationKind ||= isIterationKind(name);
    replacesWithFunction ||= takesReplacement(name);
  }
  // With the root held, a conversion of an object without a prototype walks its chain and throws. (#8995) A `super(…)`
  // tests whether the parent is `Object`, which holds the root and the conversions that objects inherit from it.
  if (rootless || derivedClasses || methods.reads(PROTO_KEY)) realmFamilies.add("object");
  reserveImplicitFamilies(realmFamilies, lane, (name) => memberNames.has(name) || methods.reads(name));
  if (mathOwnProperties) realmFamilies.add("math");
  if (namesSharedBytes(identifiers)) realmFamilies.add("sharedBuffer");
  // A fresh realm's global object also supplies its own eval.
  reserveObjectFamilies(realmFamilies, realmObjects, memberNames, globalObject || methods.crossRealm);
  iteratorKey = (iterates && reserveTrappedIteration(realmFamilies, computedRead, methods)) || iteratorKey;
  reserveIterators(realmFamilies, methodValues, iteratorKey, namesArrayIterationKind || iteratorKey, {
    argumentsObjects,
    held: iterableCollections.size > 0,
    iterated: iterates || namesIteratingStatic(memberNames),
    yieldsEntries: iterableCollections.has("Map") || memberNames.has("entries"),
  });
  if (parsesJson) reserveParsedJson(realmFamilies, methodValues);
  present ||= parsesJson;
  // (#8565) A stack's disposal calls each resource's method through the dispatcher, the realm's own included.
  functions ||= parsesJson || holdsDisposableStacks(realmFamilies);
  reserveIteratorDisposers(realmFamilies, symbolKeys, methodValues);
  const callsObject = readsObjectValue || memberNames.has("constructor") || withEnvironment;
  if (realmFamilies.has("object")) reserveRootValues(methodValues, callsObject, listsOwnKeys);
  // (#9202) A list's or a parameter's constructors take the same arguments, which may be a message where one iterates.
  iteratesString ||= [...newTargets.unnamed()].some(iteratesArgument);
  // (#8983) Reserved first, for its `next` read as a value.
  if (iteratesString) realmFamilies.add("stringIterator");
  methods.reserve(methodValues, realmFamilies, computedRead || withEnvironment);
  if (readsString) methodNames.stringStatics.forEach((name) => methodValues.add(name));
  holdPrimitiveWrappers(wrappers, methodValues, realmFamilies.has("object"));
  const escapes = readsGlobal("Object") || sourceFiles.some((file) => sourceLetsIntrinsicEscape(file, "Object"));
  const heldStatics = escapes ? new Set([...HELD_OBJECT_STATICS, ...staticValues]) : staticValues;
  if (escapes || [...staticValues].some(makesRealmArray)) realmFamilies.add("array");
  if (heldStatics.has("assign")) wrappers.add("String");
  const symbols = reachableSymbols(sourceFiles, { namesSymbol, readsGlobal, realmFamilies });
  const mayCallOnString = callsStringMethods || namesPatternMethod(memberNames) || wrappers.has("String");
  reserveRegExpFamilies(realmFamilies, methodNames.ofRegExp, mayCallOnString, symbols);
  const reachable = holdRegExpProtocol(realmFamilies, methodNames, methodValues, symbols);
  // (#8411) Again, for a RegExp String iterator's `next` read as a value. The first call cannot wait until its family is
  // reserved: a `valueOf` it adds holds the String wrapper, which may reserve the RegExp family above.
  if (realmFamilies.has("regexpStringIterator"))
    methods.reserve(methodValues, realmFamilies, computedRead || withEnvironment);
  // A program that names `Symbol` without holding the realm's refuses ToPrimitive of an object, which a detached
  // concat's body needs. A read of the property alone still returns the builtin.
  if (namesUnheldSymbol({ namesSymbol, realmFamilies })) methodValues.delete("concat");
  // (#8347) A RegExp replace's function replacement takes the captures as an argument list; without the RegExp family
  // no search value is a RegExp.
  if (replacesWithFunction && realmFamilies.has("regexp")) argumentLists = true;
  reserveArrayWrappers(realmFamilies, wrappers, memberNames, methodValues, borrowsForString);
  const holdsIterator = iteratorKey || namesArrayIterationKind || syncGenerators;
  const readsConstructor = memberNames.has("constructor") || computedRead || readsDescriptors;
  const iterators = iteratorReach(realmFamilies, methodValues, holdsIterator, readsConstructor, storesAccessor);
  const mayHoldStringObjects = wrappers.has("String");
  if (computedRead) methodNames.iteratorTexts.forEach((name) => lazyIteratorNames.add(name));
  holdLazyIterators(realmFamilies, lazyIteratorNames, iterators, mayHoldStringObjects, iteratorKey && computedRead);
  holdReadWrappers(wrappers, realmFamilies, callsStringMethods || iteratesString, readPrimitives);
  if (iterableCollections.size > 0) holdSetProtocol(realmFamilies, methodValues, memberNames);
  const functionValues = functionsCreated(madeFunctions, lane.inPlaceFunctions?.(realmFamilies.has("bigint")));
  present ||= functionValues.some(mayOwnPrototype);
  copiesProperties ||= heldStatics.has("assign") || realmFamilies.has("keyedPromise");
  if (functionPrototypes.mayLinkFunction(lane.needs?.mayInheritFromFunction)) realmFamilies.add("proxy");
  readsDescriptors ||=
    [...heldStatics].some(isDescriptorRead) || LOOKUP_METHODS.some((m) => methodNames.ofPrototypes.has(m));
  return {
    ...whereTrue({
      argumentsObjects,
      argumentLists,
      listsOwnKeys,
      weakCollections,
      readsListedNames: computedRead && identifiers.has(OWN_KEY_LISTS["js.object.own-names"].method),
      iteratorKey,
      delegatesYield,
      ...iterators,
      ...spelled.facts(),
      immutableBuffers: IMMUTABLE_BUFFER_METHODS.some((name) => identifiers.has(name) || methodValues.has(name)),
      derivedClasses,
      readsDescriptors,
      globalNames: globalNames === "all",
      queriesOwnKeys: listsOwnKeys || copiesProperties,
      rawJson: methodNames.rawJson(),
      recompilesRegExp: methodNames.recompilesRegExp(),
      linksFresh: functionPrototypes.linksFresh(derivedClasses),
    }),
    ...entryFacts(sourceFiles, identifiers, realmFamilies, lane),
    reachableSymbols: reachable,
    ...symbolKeyFacts(symbolKeys, realmFamilies.has("symbol") && realmFamilies.has("date")),
    ...newTargets.held(methodNames.ofPrototypes.has("bind")),
    present: present || argumentsObjects || globalObject || realmFamilies.has("error"),
    functions: functions || functionValues.length > 0,
    namesSymbol,
    prototypeMethodNames: methodNames.ofPrototypes,
    regexpLegacyNames: methodNames.regexpLegacy.hold(realmFamilies, methodValues, computedRead),
    methodValues,
    lazyIteratorNames,
    globalObject,
    realmFamilies,
    mathOwnProperties,
    mutableObjectStatics: readsObjectValue && !foldsObjectStatic,
    wrappers,
    mayHoldStringObjects,
    staticValues: heldStatics,
    deletes,
    createsFromPrototype,
    // A key built at run time names it too, where an object that has it can be read by one.
    setsPrototypeOf:
      setsPrototypeOf || methodValues.has(PROTO_KEY) || (computedRead && (escapes || realmFamilies.has("reflect"))),
    onlyRegExpPatterns: readsRegExpPattern(methodNames.ofRegExp) && lane.onlyRegExpPatterns?.() === true,
  };
}

/**
 * (#7354 G1) The realm constructor or (#7709) plain object a name reads as the unchanged global (`identifier-read.ts`
 * reads it the same way, through `realmIntrinsicRead`), and (#7580) the member it reads off it: a member name, a label,
 * a type or a binding of the same spelling is no such read, nor a receiver the front end folds (`realmReceiverRead`),
 * which reaches no object. `notesFoldedStatic` hears of each folded static of `Object`.
 */
const realmReader =
  (globals: RealmGlobals, isolatedSymbolBinding: (node: ts.Identifier) => boolean, notesFoldedStatic: () => void) =>
  (node: ts.Identifier) => {
    const ctor = realmConstructorId(node.text);
    const object = realmObjectOf(node.text);
    if (ctor === undefined && object === undefined) return undefined;
    if (isNonReferenceName(node) || isTypePosition(node) || !globals.isPristineGlobal(node)) return undefined;
    // (#7934) The proven `Symbol.iterator` key and `typeof Symbol` are folded: they reach no object.
    if (isIteratorKeyOrTypeof(node) && isolatedSymbolBinding(node)) return undefined;
    const { folded, member } = realmReceiverRead(node, globals);
    if (folded && ctor?.family === "object" && member !== "prototype") notesFoldedStatic();
    return folded ? undefined : { ctor, object, member };
  };
type RealmRead = NonNullable<ReturnType<ReturnType<typeof realmReader>>>;

/** Whether `node` reads the global object: a script's top-level `this`, `globalThis` or a script's property. */
const readsGlobalObject = (
  node: ts.Node,
  globals: RealmGlobals,
  topLevelThis: TopLevelThisPlan,
  readsScriptProperty: (node: ts.Identifier) => boolean,
): boolean =>
  topLevelThis(node) === "script" ||
  readsGlobalThisObject(node, globals.isPristineGlobal) ||
  (ts.isIdentifier(node) && readsScriptProperty(node));

/** Whether `read`, which `node` is, may lead to `JSON.parse` or `JSON.rawJSON`. */
const mayParseJson = (node: ts.Node, read?: { readonly object?: RealmObject; readonly member?: string }): boolean =>
  read?.object?.family === "json" &&
  (read.member === undefined || read.member === "parse" || read.member === "rawJSON") &&
  !ts.isTypeOfExpression(outermostParenthesized(node as ts.Identifier).parent);

/** The facts that hold, as the properties a {@link ProgramObjects} has only then. */
const whereTrue = <Fact extends string>(facts: Readonly<Record<Fact, boolean>>): { readonly [F in Fact]?: true } =>
  Object.fromEntries(Object.entries(facts).filter(([, holds]) => holds)) as {
    readonly [F in Fact]?: true;
  };

function holdWrapper(
  wrappers: Set<PrimitiveObjectConstructor>,
  realmFamilies: Set<RealmFamily>,
  kind: PrimitiveObjectConstructor,
): void {
  wrappers.add(kind);
  realmFamilies.add("wrapper");
}

/** What an async function's call reaches. */
const ASYNC_FUNCTION_FAMILIES: readonly RealmFamily[] = ["generator", "function", "promise", "asyncFunction"];
/** What a coroutine reaches that fails with an error of its own. */
const FAILING_COROUTINE: readonly RealmFamily[] = [...ASYNC_FUNCTION_FAMILIES, "error"];

/**
 * What a program reaches without an expression that makes it: a module namespace of `lane` has a symbol key, (#8415)
 * Array.fromAsync, which a program with Arrays `reads`, runs as a coroutine of its own, (#8898) as an
 * AsyncDisposableStack's disposal does, (#8586) a keyed Promise combinator resolves with an object without a prototype,
 * whose conversion throws where the root is held, (#9105) V8's stack hook takes an array, and (#9201) Map.groupBy makes
 * one of each group.
 */
function reserveImplicitFamilies(
  realmFamilies: Set<RealmFamily>,
  lane: Pick<ProgramLane, "moduleNamespaces" | "generatorObjects" | "throwsErrors">,
  reads: (name: string) => boolean,
): void {
  if (lane.throwsErrors) realmFamilies.add("error");
  if (lane.moduleNamespaces) realmFamilies.add("symbol");
  const startsCoroutine =
    (realmFamilies.has("array") && reads("fromAsync")) || realmFamilies.has("asyncDisposableStack");
  if (lane.generatorObjects && startsCoroutine) ASYNC_FUNCTION_FAMILIES.forEach((family) => realmFamilies.add(family));
  if (reads(ERROR_PREPARE_STACK_TRACE)) realmFamilies.add("array");
  if (realmFamilies.has("collection") && reads(MAP_GROUP_BY)) realmFamilies.add("array");
  if (realmFamilies.has("promise") && KEYED_COMBINATORS.some(reads)) realmFamilies.add("keyedPromise").add("object");
}

/**
 * (#8361, #8371) A lazy iterator helper or a static of %Iterator% makes an iterator over one the source holds. The
 * statics and `flatMap` iterate objects, which an array answers with an array iterator and a String object with a string
 * iterator; Iterator.from takes a string too, and `chunks` and `windows` yield arrays. `names` keeps the statics only where
 * the source reaches %Iterator%.
 *
 * (#9742) `object[key]`, whose key may be Symbol.iterator, reads the method of a String object too.
 */
function holdLazyIterators(
  realmFamilies: Set<RealmFamily>,
  names: Set<string>,
  { holdsIterators, reachesIterator }: Pick<IteratorReach, "holdsIterators" | "reachesIterator">,
  stringObjects: boolean,
  readsIteratorByKey: boolean,
): void {
  if (stringObjects && readsIteratorByKey) realmFamilies.add("stringIterator");
  if (!holdsIterators) return;
  if (!reachesIterator) ITERATOR_STATICS.forEach(([name]) => names.delete(name));
  if (![...names].some(isLazyIteratorName) || !holdsIteratorFamily(realmFamilies)) return;
  realmFamilies.add("lazyIterator");
  if (names.has("chunks") || names.has("windows")) realmFamilies.add("array");
  if (![...ITERATOR_STATICS.map(([name]) => name), "flatMap"].some((name) => names.has(name))) return;
  realmFamilies.add("array").add("arrayIterator");
  if (stringObjects || names.has("from")) realmFamilies.add("stringIterator");
}

/**
 * What `node`'s call reaches where it is a coroutine, a generator frame: (#8333) an async function's answers a promise,
 * and (#8386) an async generator's methods answer promises.
 */
function coroutineFamilies(node: ts.Node): readonly RealmFamily[] {
  if (isSyncGeneratorFunction(node)) return ["generator", "function"];
  if (isAsyncFunction(node)) return ASYNC_FUNCTION_FAMILIES;
  // (#8722) A module that awaits runs as a coroutine too; its evaluation fails with an Error if it never settles.
  if (ts.isSourceFile(node)) return suspendsAtAwait(node) ? FAILING_COROUTINE : [];
  // (#8894) An `import()` is one of its own, which lists the attributes of its options in an array.
  if (isImportCall(node) && importPhase(node) !== "evaluate")
    return node.arguments.length > 1 ? [...FAILING_COROUTINE, "array", "object"] : FAILING_COROUTINE;
  return isAsyncGeneratorFunction(node) ? ["generator", "function", "promise", "asyncGenerator"] : [];
}

/** (#9436) Whether `member`, spelled `key`, is stored into under a key of %IteratorPrototype%'s accessors. */
const storesIteratorAccessor = (
  member: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  key: string | undefined,
): boolean =>
  (key === "constructor" ||
    (ts.isElementAccessExpression(member) && wellKnownSymbolRead(member.argumentExpression) === "toStringTag")) &&
  isStoreTarget(member);

/** What of the iterators the source may reach (`ProgramObjects`): an iterator object, %Iterator%, and its setters. */
type IteratorReach = {
  readonly [reach in "holdsIterators" | "reachesIterator" | "storesIntoIterators"]: boolean;
};
/**
 * (#8358) An iterator object: `holds` where the source shows one, else what `keys`, `values` or `entries` read as a
 * value answers. (#8361) An async function's frame, of the generator family too, is none the source can reach. (#8397)
 * %Iterator%: that object's `constructor`, or (#8961) the global `Iterator`. (#9436) The setters of its prototype: that
 * global, or a store under a key of theirs.
 */
function iteratorReach(
  realmFamilies: ReadonlySet<RealmFamily>,
  methodValues: ReadonlySet<string>,
  holds: boolean,
  readsConstructor: boolean,
  storesAccessor: boolean,
): IteratorReach {
  const named = realmFamilies.has("iterator");
  const holdsIterators = named || holds || ITERATION_KINDS.some((kind) => methodValues.has(kind));
  return {
    holdsIterators,
    reachesIterator: named || (holdsIterators && readsConstructor),
    storesIntoIterators: named || (holdsIterators && storesAccessor),
  };
}

/**
 * (#8407) A Set method that takes another set calls that set's `has` and `keys` as values, and a Map's or a Set's
 * `keys` answers a collection iterator.
 */
function holdSetProtocol(
  realmFamilies: Set<RealmFamily>,
  methodValues: Set<string>,
  memberNames: ReadonlySet<string>,
): void {
  if (!SET_ALGEBRA_METHODS.some((name) => memberNames.has(name) || methodValues.has(name))) return;
  realmFamilies.add("collectionIterator");
  // `Set.prototype.keys` is `values`.
  for (const name of ["has", "keys", "values"]) methodValues.add(name);
}

/** The properties that RegExpExec, @@replace and @@split read off a RegExp. */
const REGEXP_PROTOCOL: ReadonlySet<string> = new Set([
  REGEXP_EXEC_METHOD,
  ...REGEXP_ACCESSORS.filter((name) => name !== "source"),
]);

/**
 * Whether `node` is the name of one of the {@link REGEXP_PROTOCOL} where a program writes or deletes a member of an
 * object, or the key of a call like `Object.defineProperty(o, "exec", …)`. A parser's `this.flags = flags` is none:
 * `this` is a RegExp in the methods of its heirs alone, which have their own checks (`unlessSubclassMade`).
 */
function shadowsRegExpProtocol(node: ts.Identifier | ts.StringLiteralLike): boolean {
  if (!REGEXP_PROTOCOL.has(node.text)) return false;
  const { parent } = node;
  if (ts.isCallExpression(parent)) return ts.isStringLiteralLike(node) && parent.arguments[1] === node;
  if (!ts.isPropertyAccessExpression(parent) && !ts.isElementAccessExpression(parent)) return false;
  if (memberKeyOf(parent) !== node || parent.expression.kind === ts.SyntaxKind.ThisKeyword) return false;
  return occurrenceIsWriteTarget(parent);
}

/**
 * (#9774) `symbols` ({@link reachableSymbols}) with @@replace and @@split where the program calls them on a
 * RegExp whose `exec` or flags may be its own: the realm's matcher reads neither, the steps of these methods do.
 */
function holdRegExpProtocol(
  realmFamilies: ReadonlySet<RealmFamily>,
  { ofRegExpSteps, shadowsRegExp }: ReturnType<typeof methodNameSurvey>,
  methodValues: Set<string>,
  symbols: ReadonlySet<WellKnownSymbolName>,
): ReadonlySet<WellKnownSymbolName> {
  if (!shadowsRegExp() || !realmFamilies.has("regexp") || ofRegExpSteps.size === 0) return symbols;
  methodValues.add(REGEXP_EXEC_METHOD);
  return new Set([...symbols, ...ofRegExpSteps]);
}

/**
 * (#8983) The constructors a read of the global object by a computed name may answer to a call or a `new`. Each costs its
 * algorithm, so only those whose names the source spells, as a word or a string; calling any other aborts by name, but
 * for the wrapper constructors ({@link reserveGlobalNames}).
 */
function constructorsReadByName(
  sourceFiles: readonly ts.SourceFile[],
  readsGlobal: (name: string) => boolean,
): readonly RealmConstructor[] {
  return spelledConstructors(sourceFiles, ({ name }) => readsGlobal(name));
}

/**
 * The constructors a value may be, of those `mayRead` answers for: their names the source spells, as a word or a string,
 * or it writes their objects as literals.
 */
function spelledConstructors(
  sourceFiles: readonly ts.SourceFile[],
  mayRead: (candidate: RealmConstructor) => boolean,
): readonly RealmConstructor[] {
  const constructors = VALUE_CONSTRUCTORS.filter(mayRead);
  if (constructors.length === 0) return constructors;
  const spelled = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) spelled.add(node.text);
    else if (ts.isArrayLiteralExpression(node)) spelled.add("Array");
    else if (ts.isRegularExpressionLiteral(node)) spelled.add("RegExp");
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  return constructors.filter(({ name }) => spelled.has(name));
}

/**
 * (#8551) What a program holds that may read each built-in `readsGlobal` answers for from the global object, and (#9654)
 * for each it stores there: the realm holds the same ones (`heldFamilies`).
 */
function reserveGlobalNames(
  readsGlobal: (name: string) => boolean,
  stored: ReadonlySet<string>,
  realmFamilies: Set<RealmFamily>,
  wrappers: Set<PrimitiveObjectConstructor>,
  methodValues: Set<string>,
): void {
  const read = GLOBALS_HELD_UNSTORED.filter(({ name }) => readsGlobal(name));
  for (const { family } of [...read, ...[...stored].map((name) => HELD_GLOBALS.get(name)!)])
    if (family) realmFamilies.add(family);
  for (const wrapper of Object.values(OBJECT_OF_PRIMITIVE)) {
    if (!readsGlobal(wrapper)) continue;
    wrappers.add(wrapper);
    if (VALUE_CONSTRUCTORS.some(({ name }) => name === wrapper)) methodValues.add(wrapper);
  }
}

function isWeakCollection(ctor: RealmConstructor | undefined): boolean {
  return ctor?.name === "WeakMap" || ctor?.name === "WeakSet";
}

/** The families a read of a constructor's `member` reaches: its `constructor` is %Function% (`Error.constructor`). */
function addFamilies(realmFamilies: Set<RealmFamily>, family: RealmFamily, member: string | undefined): void {
  realmFamilies.add(family);
  if (member === "constructor") realmFamilies.add("function");
}

/**
 * (#7771) JSON.parse's text determines its result: a parsed Array or ordinary Object exposes its prototype though the
 * source has no literal or constructor of that family. Its reviver is a function value, called with three arguments
 * through the built-in caller's dispatcher, which `parse` held as a value brings.
 */
function reserveParsedJson(realmFamilies: Set<RealmFamily>, methodValues: Set<string>): void {
  realmFamilies.add("array").add("object");
  methodValues.add("parse");
}

/** Whether one of `names` makes a RegExp of its argument: a String method, not `exec`. */
const readsRegExpPattern = (names: ReadonlySet<string>): boolean =>
  [...names].some((name) => name !== REGEXP_EXEC_METHOD);

/**
 * What the RegExp methods `names` spells create: a String's pattern without a Symbol method, a match's Array; (#8411)
 * both matchAll methods make a RegExp String iterator, which answers them, and (#8431) @@split an Array of the parts.
 */
function reserveRegExpFamilies(
  realmFamilies: Set<RealmFamily>,
  names: ReadonlySet<string>,
  mayCallOnString: boolean,
  symbols: ReadonlySet<WellKnownSymbolName>,
): void {
  if (mayCallOnString && readsRegExpPattern(names)) realmFamilies.add("regexp");
  if (!realmFamilies.has("regexp")) return;
  const matchesAll = names.has("matchAll") || symbols.has("matchAll");
  if (names.size > 0 || matchesAll || symbols.has("split")) realmFamilies.add("array");
  if (matchesAll) realmFamilies.add("regexpStringIterator");
}

/**
 * (#9676) Whether the traps of a proxy may read an iteration's methods off another object, and if so their reservation:
 * a `get` trap is handed the names an iteration reads, and what it reads by them is called as a value.
 */
function reserveTrappedIteration(
  realmFamilies: ReadonlySet<RealmFamily>,
  computedRead: boolean,
  { noteRenamed }: ReturnType<typeof methodValueSurvey>,
): boolean {
  if (!realmFamilies.has("proxy") || !(computedRead || realmFamilies.has("reflect"))) return false;
  ARRAY_ITERATION.forEach(noteRenamed);
  return true;
}

/**
 * The iterators the program may create. (#8114) `keys`, `values` and `entries` of an array or a TypedArray create an
 * array iterator; (#8119) so does its @@iterator, which is their `values` read as a value: `namesKind`. (#8126) A Map or
 * a Set iterator is created by `entries`, `keys` or `values`, by @@iterator (`entries` or `values` read as a value), and
 * by an iteration that may reach a Map or a Set (Array.from included). (#9838) An arguments object iterates by the
 * `values` of an array (§10.4.4.6), also in a program without arrays.
 */
function reserveIterators(
  realmFamilies: Set<RealmFamily>,
  methodValues: Set<string>,
  iteratorKey: boolean,
  namesKind: boolean,
  /** `held`: a Map or a Set; `yieldsEntries`: the default iterator of a Map is its `entries`. */
  iteration: Readonly<Record<"argumentsObjects" | "held" | "iterated" | "yieldsEntries", boolean>>,
): void {
  if (iteration.argumentsObjects && (iteratorKey || iteration.iterated)) realmFamilies.add("array");
  if (iteration.held && (namesKind || iteration.iterated)) {
    realmFamilies.add("collectionIterator");
    // An entry is an Array, which the program may iterate in its turn.
    if (iteration.yieldsEntries) realmFamilies.add("array");
    if (iteratorKey) Object.values(COLLECTION_DEFAULT_ITERATION).forEach((name) => methodValues.add(name));
  }
  if (namesKind && (realmFamilies.has("array") || realmFamilies.has("typedArray"))) {
    realmFamilies.add("arrayIterator");
    if (iteratorKey) methodValues.add("values");
  }
}

function reserveArrayWrappers(
  realmFamilies: Set<RealmFamily>,
  wrappers: Set<PrimitiveObjectConstructor>,
  memberNames: ReadonlySet<string>,
  methodValues: ReadonlySet<string>,
  borrowsForString: () => boolean,
): void {
  // Array.prototype.toLocaleString performs GetV on each live element. Its wrapper and the inherited
  // Object.prototype.toLocaleString are observable even when the source names neither constructor.
  if (realmFamilies.has("array") && memberNames.has(BUILTIN_RUNG_NAMES.localeString)) {
    realmFamilies.add("object");
    realmFamilies.add("wrapper");
    PRIMITIVE_OBJECT_CONSTRUCTORS.forEach((kind) => wrappers.add(kind));
  }
  // (#8590) %TypedArray%.prototype.toLocaleString performs GetV on each Number element.
  if (realmFamilies.has("typedArray") && memberNames.has(BUILTIN_RUNG_NAMES.localeString))
    holdWrapper(wrappers, realmFamilies, OBJECT_OF_PRIMITIVE.number);
  // A borrowed array method boxes every primitive receiver, which can escape through an inherited length accessor.
  // (#9345) String's wrapper is held where a call may pass a string. (#7694) Number's and Boolean's are held whenever an
  // array method is read as a value, though no call may pass one; they cost about 8 KB per such program (measured in the
  // #7694 issue notes). It follows the Array family's last source (including RegExp.prototype.exec) so a borrowed call
  // there still boxes.
  if (BUILTIN_RUNG_NAMES.array.some((name) => methodValues.has(name)) && realmFamilies.has("array")) {
    for (const name of PRIMITIVE_OBJECT_CONSTRUCTORS)
      if (name !== "String" || methodValues.has("concat") || borrowsForString()) wrappers.add(name);
  }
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

/**
 * Object.prototype.valueOf wraps its receiver and Object(value) can take any primitive. String.raw wraps both the
 * template and its raw value.
 */
function holdPrimitiveWrappers(
  wrappers: Set<PrimitiveObjectConstructor>,
  methods: ReadonlySet<string>,
  holdsObject: boolean,
): void {
  if (methods.has("raw") || (holdsObject && (methods.has("valueOf") || methods.has("Object"))))
    PRIMITIVE_OBJECT_CONSTRUCTORS.forEach((kind) => wrappers.add(kind));
}
