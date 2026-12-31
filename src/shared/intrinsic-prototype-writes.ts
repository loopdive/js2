// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a program does to the prototypes of `Array`, `Function`, `Object`,
 * `RegExp` and `String`, and to the global object, from one pure-AST walk over
 * every mention of them. The consumers ask these questions:
 *
 *   - {@link sourceWritesPrototype}: the legacy array-iteration brand (#1719,
 *     `sourceOverridesArrayIterator`) asks whether the program writes a member
 *     with `=`, deletes one, or passes the prototype to
 *     `Object.defineProperty`/`defineProperties`. Its byte-identity contract
 *     pins exactly that set.
 *   - {@link sourceMayPatchPrototype}: the IR's destructuring readers and its
 *     `String.prototype.<m>.call` borrow (#7106) assume the realm's own
 *     prototypes, so they ask the conservative question. A prototype
 *     (`Array.prototype`, `globalThis.Object.prototype`,
 *     …) may be patched unless every mention of it is the object of a plain
 *     member read (`Array.prototype.map.call(…)`). A stored-into member
 *     (compound, logical and destructuring targets included), a deleted one, a
 *     call with the prototype as `this` (`Object.prototype.__defineGetter__`)
 *     and any escape (`Reflect.set(Array.prototype, …)`, `Object.assign`,
 *     `Object.setPrototypeOf`, an alias, an operand) all count. So does any
 *     escape of the constructor itself (`var S = String; S.prototype.m = f`,
 *     `f(String)`, `String["prototype"]`): only a call, a `new`, a member
 *     read and a `typeof` / `instanceof` / equality operand are inert. A
 *     constructor reached as a member of any object (`globalThis["String"]`,
 *     `this.String`) is the constructor. A patch that
 *     never names the prototype (`%ArrayIteratorPrototype%` reached through
 *     `Object.getPrototypeOf`) is not seen by it; a consumer that must also
 *     exclude those routes asks {@link sourceNamesReflectiveRoute}, and
 *     {@link sourceWritesMemberNamed} for a member it reads by name.
 *   - {@link sourceMayWriteGlobalObject}: the always-`undefined` `var` proof
 *     asks whether a global `var` may be written as a property of the global
 *     object under a name the source does not spell: `this`, `globalThis`,
 *     `self`, `window` or `global` anywhere but an inert use (`this[k] = v`,
 *     `Object.assign(this, …)`), unless a top-level `let`, `const` or class of the file has the name.
 *   - {@link sourceMayReplaceArrayIterator}: the IR's calls (#8532) take the
 *     elements of a spread literal from the source unless this file may
 *     replace the iterator the spread asks.
 *   - {@link sourceRunsDynamicCode}: the same consumers ask whether code the
 *     walk cannot see may run (`eval`, `Function`, by any name route).
 *   - The IR's own-property tests (#7339) ask whether any object may carry an
 *     own member of a name: {@link sourceSpellsName} (the name spelled other
 *     than as a member read's name), {@link sourceMayWriteUnspelledMember} (a
 *     member installed under a name the source does not spell) and
 *     {@link sourceCreatePrototypes} (what every `Object.create` makes from).
 */
import { forEachChild, ts } from "../ts-api.js";
import { isAmbientDeclaration } from "./ambient-declarations.js";
import { EQUALITY_OPERATORS, isUndeclaredInFile, isUnshadowedGlobalConstant } from "./ambient-intrinsics.js";
import {
  bindingIsUniqueAndNeverWritten,
  isBindingSiteName,
  isStoreOnlyTarget,
  isStoreTarget,
  isTypePosition,
  skipOuterExpressions,
} from "./binding-writes.js";
import { isDirectEvalCall } from "./body-references-own-this.js";
import { isProvidedGlobalName } from "./contracts/provided-global-name.js";
import { scriptGlobalLexicalNames } from "./script-lexical-names.js";

export type PatchableIntrinsic = "Array" | "Boolean" | "Function" | "Number" | "Object" | "RegExp" | "String";

interface PrototypeUse {
  readonly writes: Set<PatchableIntrinsic>;
  /** The places that may patch each prototype. */
  readonly mayPatch: Map<PatchableIntrinsic, ts.Node[]>;
  /** (#7580) Intrinsics a use other than an inert one hands on (an alias, an argument, a stored value). */
  readonly escapes: Set<PatchableIntrinsic>;
  /** (#8624) What the source does with an intrinsic besides what runs no code of the program ({@link constructorUse}). */
  readonly constructorMembers: Map<PatchableIntrinsic, Map<string | undefined, ts.Node[]>>;
  /** Names the source stores into, deletes or defines on anything: `x.call = f`, `String = v`. */
  readonly writtenNames: Set<string>;
  readonly writtenMemberNames: Set<string>;
  /** Where the source names a {@link REFLECTIVE_NAMES} route or has a `with` statement. */
  readonly reflective: ts.Node[];
  /** Each use of the global object (`this`, `globalThis`, `self`, `window`, `global`) other than an inert one. */
  readonly globalObjectEscapes: ts.Node[];
  /** The same names have a use other than as the operand of `typeof`. */
  namesGlobalObject: boolean;
  /** A member of the global object is read that gives the object back: `this.valueOf()`, `globalThis.globalThis`. */
  readsGlobalObjectBack: boolean;
  /**
   * Each read of `eval` or `Function` other than as an operand or for its `prototype`: code the walk cannot see may
   * run.
   */
  readonly dynamicCodeReferences: ts.Expression[];
  /** (#8551) The `globalThis` of each read by a key the source does not spell ({@link isComputedGlobalRead}). */
  readonly computedGlobalReads: ts.Identifier[];
  /** A member may be installed under a name the source does not spell ({@link installsUnspelledMember}). */
  unspelledWrite: boolean;
  /** The key of each store `x[e] = v` whose `e` is no constant: the other way to install such a member. */
  readonly computedStoreKeys: ts.Expression[];
  /** A member of an object which exists may be written, defined or removed under such a name. */
  unspelledChange: boolean;
  /** Names a member access may spell: of `x.k`, but for those of `objectIterationStatic`, and every string's text. */
  readonly memberNames: Set<string>;
  /** `Object.keys`, `.values` or `.entries` is named, of an `Object` the file does not declare. */
  objectIterationStatic: boolean;
  /** Names spelled other than as a member read's name: string literals, bindings, keys, references. */
  readonly spelledNames: Set<string>;
  /** The prototype operand of every mention of `Object.create`; `null` where it is not called directly. */
  readonly createPrototypes: (ts.Expression | null)[];
}

const PATCHABLE: ReadonlySet<string> = new Set<PatchableIntrinsic>([
  "Array",
  "Boolean",
  "Function",
  "Number",
  "Object",
  "RegExp",
  "String",
]);

/** Names the global object goes by: the standard one and the hosts' (`$262.global` included). */
export const GLOBAL_OBJECT_NAMES: ReadonlySet<string> = new Set(["globalThis", "self", "window", "global"]);

/** Names that run source text as code. */
export const DYNAMIC_CODE_NAMES: ReadonlySet<string> = new Set(["eval", "Function"]);

/** (#8157) The read, on `Object` and `Reflect`, whose descriptor can hold an accessor's getter. */
export const DESCRIPTOR_READ = "getOwnPropertyDescriptor";
/** (#8651) That read for every own key, on `Object` alone. */
export const DESCRIPTORS_READ = "getOwnPropertyDescriptors";

/**
 * Names that reach a prototype without spelling `X.prototype`:
 * `Object.getPrototypeOf(v)`, `v.__proto__`, `Reflect.set(…)`,
 * `v.constructor.prototype`. (#7106 lever O refuses the same names for
 * `Object`'s statics; the two lists merge into one helper.)
 */
const REFLECTIVE_NAMES: ReadonlySet<string> = new Set([
  "constructor",
  "getPrototypeOf",
  "setPrototypeOf",
  "__proto__",
  "Reflect",
]);

/** A computed read of this name may expose an unseen global binding writer. */
export function mayReadGlobalBindingWriter(name: string): boolean {
  return DYNAMIC_CODE_NAMES.has(name) || REFLECTIVE_NAMES.has(name) || GLOBAL_OBJECT_NAMES.has(name);
}

const cache = new WeakMap<ts.SourceFile, PrototypeUse>();

const afterUnseenCode = new WeakSet<ts.SourceFile>();
/** (#8635) Code the program does not hold, a stored library's, has run in its realm: any prototype may be patched. */
export const markRunsAfterUnseenCode = (sourceFile: ts.SourceFile): void => void afterUnseenCode.add(sourceFile);
export const runsAfterUnseenCode = (sourceFile: ts.SourceFile): boolean => afterUnseenCode.has(sourceFile);

export function sourceMayPatchPrototype(sourceFile: ts.SourceFile, intrinsic: PatchableIntrinsic): boolean {
  return runsAfterUnseenCode(sourceFile) || prototypeUse(sourceFile).mayPatch.has(intrinsic);
}

/**
 * Whether the source names a route to a prototype that does not spell it: a
 * {@link REFLECTIVE_NAMES} name (an observed `constructor` aside) or `with`.
 */
export function sourceNamesReflectiveRoute(sourceFile: ts.SourceFile): boolean {
  return prototypeUse(sourceFile).reflective.length > 0;
}

/**
 * (#8624) The members the source reads off the constructor `intrinsic` by name, with the places, `undefined` among them if a use of it
 * may hand it to code of the program ({@link constructorUse}). A member the realm does not define is the program's own, or
 * one of `Function.prototype`: called there, or as a getter, it sees the constructor as its `this`
 * (`String.patch = function () { this.prototype.trim = f; }; String.patch()`).
 */
export function sourceConstructorMembers(
  sourceFile: ts.SourceFile,
  intrinsic: PatchableIntrinsic,
): ReadonlyMap<string | undefined, readonly ts.Node[]> {
  return prototypeUse(sourceFile).constructorMembers.get(intrinsic) ?? new Map();
}

/**
 * (#9864) The places for which {@link sourceMayPatchPrototype} of one of `intrinsics`, {@link sourceNamesReflectiveRoute},
 * {@link sourceMayWriteGlobalObject} or {@link sourceRunsDynamicCode} holds: none where none of them does.
 */
export function sourcePrototypeRoutes(
  sourceFile: ts.SourceFile,
  intrinsics: readonly PatchableIntrinsic[],
): readonly ts.Node[] {
  const { mayPatch, reflective, globalObjectEscapes, dynamicCodeReferences } = prototypeUse(sourceFile);
  return [
    ...(runsAfterUnseenCode(sourceFile) ? [sourceFile] : []),
    ...intrinsics.flatMap((intrinsic) => mayPatch.get(intrinsic) ?? []),
    ...reflective,
    ...globalObjectEscapes,
    ...dynamicCodeReferences,
  ];
}

/** Whether the global object escapes, so a global property may be written under a computed name. */
export function sourceMayWriteGlobalObject(sourceFile: ts.SourceFile): boolean {
  return prototypeUse(sourceFile).globalObjectEscapes.length > 0;
}

/**
 * (#9090) Whether the source has the global object at hand at all. {@link sourceMayWriteGlobalObject} asks for writes
 * under a name the source does not spell and lets `globalThis["k"] = v` or `this.valueOf()` pass; this does not.
 */
export function sourceNamesGlobalObject(sourceFile: ts.SourceFile): boolean {
  return prototypeUse(sourceFile).namesGlobalObject;
}

/** Whether the source may run code it does not spell: `eval` (direct or indirect) or `Function`, by any name route. */
export function sourceRunsDynamicCode(sourceFile: ts.SourceFile): boolean {
  return sourceDynamicCodeReferences(sourceFile).length > 0;
}

/** The {@link PrototypeUse.dynamicCodeReferences}, through which it may. */
export const sourceDynamicCodeReferences = (sourceFile: ts.SourceFile): readonly ts.Expression[] =>
  prototypeUse(sourceFile).dynamicCodeReferences;

/** Whether the source may run code no source of the program holds: dynamic code other than that of `closedSites`. */
export const sourceRunsUnseenCode = (sourceFile: ts.SourceFile, closedSites?: ReadonlySet<ts.Node>): boolean =>
  prototypeUse(sourceFile).dynamicCodeReferences.some((reference) => !closedSites?.has(reference));

/** The {@link PrototypeUse.dynamicCodeReferences} that are the callee of a direct `eval(…)` call (§19.2.1.1). */
export function sourceDirectEvalCallees(sourceFile: ts.SourceFile): readonly ts.Expression[] {
  return prototypeUse(sourceFile).dynamicCodeReferences.filter((reference) => {
    let callee: ts.Node = reference;
    while (ts.isParenthesizedExpression(callee.parent)) callee = callee.parent;
    return isDirectEvalCall(callee.parent) && callee.parent.expression === callee;
  });
}

/**
 * Whether a binding named `name` may be written by a route that is no identifier write of it: code the source does
 * not spell, a reflective route, or a member of that name stored, deleted or defined on any object. A script binding
 * is a property of the global object, so `this.f = v`, `globalThis["f"] = v` and
 * `Object.defineProperty(globalThis, "f", …)` all write it; a write under a computed name is
 * {@link sourceMayWriteGlobalObject}'s question. A dynamic-code reference in `closedSites` runs no unseen code: it
 * is the callee of a literal site whose text is itself a source of the program (#7487), so that source's own writes
 * answer for it.
 */
export function sourceMayWriteBindingUnseen(
  sourceFile: ts.SourceFile,
  name: string,
  options?: { readonly memberWritesOnly?: true; readonly closedSites?: ReadonlySet<ts.Node> },
): boolean {
  const use = prototypeUse(sourceFile);
  const writes = options?.memberWritesOnly ? use.writtenMemberNames : use.writtenNames;
  return sourceRunsUnseenCode(sourceFile, options?.closedSites) || use.reflective.length > 0 || writes.has(name);
}

/** Whether a member access or a text of the source spells `name`. */
export const sourceNamesMember = (sourceFile: ts.SourceFile, name: string): boolean =>
  prototypeUse(sourceFile).memberNames.has(name);

/**
 * (#9417) Whether the source may reach a script's binding `name` other than by that identifier: by code it does not
 * spell, or as a property of the global object, by a member of that name or a computed one.
 */
export function sourceMayReachScriptBinding(sourceFile: ts.SourceFile, name: string): boolean {
  const { globalObjectEscapes, readsGlobalObjectBack } = prototypeUse(sourceFile);
  const isHandedOn = globalObjectEscapes.length > 0 || readsGlobalObjectBack;
  return isHandedOn || sourceRunsDynamicCode(sourceFile) || sourceNamesMember(sourceFile, name);
}

/**
 * (#7580) Whether the source hands the constructor `intrinsic` on: a use of its name that is no call, `new`, member
 * access, `typeof`, `instanceof` or equality operand (`var O = Object`, `f(Object)`). Only then can code that
 * does not spell the name reach the constructor's own members.
 */
export function sourceLetsIntrinsicEscape(sourceFile: ts.SourceFile, intrinsic: PatchableIntrinsic): boolean {
  return prototypeUse(sourceFile).escapes.has(intrinsic);
}

/** (#8551) The `globalThis` of each read by a key the source does not spell. The caller checks it is the global. */
export function sourceComputedGlobalReads(sourceFile: ts.SourceFile): readonly ts.Identifier[] {
  return prototypeUse(sourceFile).computedGlobalReads;
}

/**
 * Whether a member may be installed under a name the source does not spell ({@link installsUnspelledMember}); a store
 * whose key `isNumber` installs an element.
 */
export function sourceMayWriteUnspelledMember(
  sourceFile: ts.SourceFile,
  isNumber: (key: ts.Expression) => boolean = () => false,
): boolean {
  const { unspelledWrite, computedStoreKeys } = prototypeUse(sourceFile);
  return runsAfterUnseenCode(sourceFile) || unspelledWrite || !computedStoreKeys.every(isNumber);
}

/**
 * (#8624) Whether the source gives no object a member named `name`: it names one only to read it, and installs none
 * under a name it does not spell ({@link sourceMayWriteUnspelledMember}).
 */
export function sourceOnlyReadsMember(
  sourceFile: ts.SourceFile,
  name: string,
  isNumber?: (key: ts.Expression) => boolean,
): boolean {
  return (
    !sourceSpellsName(sourceFile, name) &&
    !sourceWritesMemberNamed(sourceFile, name) &&
    !sourceMayWriteUnspelledMember(sourceFile, isNumber)
  );
}

/** Whether the source spells `name` other than as a member read's name (`"hasOwnProperty"`, `{ hasOwnProperty: f }`). */
export function sourceSpellsName(sourceFile: ts.SourceFile, name: string): boolean {
  return prototypeUse(sourceFile).spelledNames.has(name);
}

/** The prototype operand of every mention of `Object.create`, in source order; `null` where it is not called directly. */
export function sourceCreatePrototypes(sourceFile: ts.SourceFile): readonly (ts.Expression | null)[] {
  return prototypeUse(sourceFile).createPrototypes;
}

/** Whether the source writes, deletes or defines a member or binding named `name` (`x.call = f`, `String = v`). */
export function sourceWritesMemberNamed(sourceFile: ts.SourceFile, name: string): boolean {
  return prototypeUse(sourceFile).writtenNames.has(name);
}

/** Whether code gives `Object.prototype` a property `name`: `Object.prototype.x`, or both as arguments of one call. */
export function definesOnObjectPrototype(node: ts.Node, name: string): boolean {
  if (ts.isPropertyAccessExpression(node) && node.name.text === "prototype" && node.expression.getText() === "Object") {
    const { parent } = node;
    if (ts.isPropertyAccessExpression(parent) && parent.name.text === name) return true;
    if (ts.isCallExpression(parent) && parent.arguments.some((key) => ts.isStringLiteralLike(key) && key.text === name))
      return true;
  }
  return ts.forEachChild(node, (child) => definesOnObjectPrototype(child, name)) === true;
}

/** Names that give a program a symbol key it does not make itself. */
const SYMBOL_KEY_ROUTES = ["Symbol", "Proxy", "getOwnPropertySymbols", "getOwnPropertyDescriptors", "ownKeys"];
/** The methods that make an array iterator. */
const ARRAY_ITERATOR_METHODS: ReadonlySet<string> = new Set(["values", "keys", "entries"]);
/**
 * Names that give a program an array's iterator, through which it reaches `%ArrayIteratorPrototype%`: its methods, a
 * symbol key (`Array.prototype[Symbol.iterator]`), `Iterator.from`, which hands out an array's own iterator, and the
 * reads that take a key as an operand. No other built-in hands one out: a spread, a pattern, `for-of`, `yield*` and
 * `Array.from` keep theirs to themselves, and the prototype chain of a generator, an iterator helper or another
 * iterator does not lead to it. A read by key (`a["val" + "ues"]`) is the caller's to answer.
 */
const ARRAY_ITERATOR_ROUTES = [
  ...ARRAY_ITERATOR_METHODS,
  ...SYMBOL_KEY_ROUTES,
  "Iterator",
  "Reflect",
  "getOwnPropertyDescriptor",
];
/** Names that copy the members of a literal onto an object which exists. */
const MEMBER_COPIERS = ["assign", "defineProperties"];

/** Whether the source spells one of `routes`, as a member's name or otherwise. */
const spellsOneOf = ({ memberNames, spelledNames }: PrototypeUse, routes: readonly string[]): boolean =>
  routes.some((name) => spelledNames.has(name) || memberNames.has(name));

/**
 * (#9598) Whether the source names a route to what iterates an array: a symbol key, under which an array, a class or a
 * prototype gets an iterator, or `Iterator`, whose `prototype` every array iterator inherits from.
 */
export const sourceNamesIterationRoute = (sourceFile: ts.SourceFile): boolean =>
  spellsOneOf(prototypeUse(sourceFile), [...SYMBOL_KEY_ROUTES, "Iterator"]);

/**
 * (#8532) Whether the source may replace what a spread takes an array's elements from: the
 * `Symbol.iterator` member of `Array.prototype`, or `next` of `%ArrayIteratorPrototype%`, which only a
 * {@link REFLECTIVE_NAMES} route reaches. A symbol key is always a computed one, so a member added to
 * `Array.prototype` under a spelled name does not count, nor does a member of a class or a literal (`{ next() {} }`,
 * `class { *[Symbol.iterator]() {} }`) that nothing copies. `readsByKey` answers whether a read by key may be of one of
 * the names. Neither code run from text nor another file is seen.
 */
export function sourceMayReplaceArrayIterator(
  sourceFile: ts.SourceFile,
  readsByKey: (names: ReadonlySet<string>) => boolean,
): boolean {
  const use = prototypeUse(sourceFile);
  const names = (routes: readonly string[]): boolean => spellsOneOf(use, routes);
  const isReflective = use.reflective.length > 0;
  const copies = names(MEMBER_COPIERS);
  const ownIterator = (use.unspelledChange || (copies && use.unspelledWrite)) && names(SYMBOL_KEY_ROUTES);
  const next = use.writtenNames.has("next") || (copies && use.spelledNames.has("next")) || use.unspelledChange;
  // `Object.keys` and its like make no array iterator while `Object` is the global (#8114).
  const reachesIterator = (): boolean =>
    names(ARRAY_ITERATOR_ROUTES) ||
    (use.objectIterationStatic && use.writtenNames.has("Object")) ||
    readsByKey(ARRAY_ITERATOR_METHODS);
  return (
    runsAfterUnseenCode(sourceFile) ||
    (ownIterator && (isReflective || use.mayPatch.has("Array"))) ||
    (next && isReflective && reachesIterator())
  );
}

function addPlace<Key>(places: Map<Key, ts.Node[]>, key: Key, at: ts.Node): void {
  const listed = places.get(key);
  if (listed) listed.push(at);
  else places.set(key, [at]);
}

function prototypeUse(sourceFile: ts.SourceFile): PrototypeUse {
  let use = cache.get(sourceFile);
  if (!use) {
    use = {
      writes: new Set(),
      mayPatch: new Map(),
      escapes: new Set(),
      constructorMembers: new Map(),
      writtenNames: new Set(),
      writtenMemberNames: new Set(),
      reflective: [],
      globalObjectEscapes: [],
      namesGlobalObject: false,
      readsGlobalObjectBack: false,
      dynamicCodeReferences: [],
      computedGlobalReads: [],
      unspelledWrite: false,
      computedStoreKeys: [],
      unspelledChange: false,
      memberNames: new Set(),
      objectIterationStatic: false,
      spelledNames: new Set(),
      createPrototypes: [],
    };
    const found = use;
    const ownNames = ownLexicalNames(sourceFile);
    const callbacks: { readonly at: ts.Node; readonly intrinsic: PatchableIntrinsic; readonly method: string }[] = [];
    const mayPatch = (intrinsic: PatchableIntrinsic, at: ts.Node): void => addPlace(found.mayPatch, intrinsic, at);
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node)) {
        const owner = prototypeOwner(node);
        if (owner && !owner.qualified && isLegacyWrite(node)) found.writes.add(owner.intrinsic);
        if (owner && !isPlainMemberRead(node)) mayPatch(owner.intrinsic, node);
      }
      const name = referencedName(node);
      if (name !== undefined) {
        const reference = node as ts.Expression;
        if (PATCHABLE.has(name) && !isInertIntrinsicUse(reference)) {
          found.escapes.add(name as PatchableIntrinsic);
          const method = name === "String" ? arrayCallbackMethod(reference) : undefined;
          if (method === undefined) mayPatch(name as PatchableIntrinsic, node);
          else callbacks.push({ at: node, intrinsic: "String", method });
        }
        if (PATCHABLE.has(name)) {
          const intrinsic = name as PatchableIntrinsic;
          const members = found.constructorMembers.get(intrinsic) ?? new Map<string | undefined, ts.Node[]>();
          found.constructorMembers.set(intrinsic, members);
          constructorUse(reference).forEach((member) => addPlace(members, member, node));
        }
        if (isComputedGlobalRead(reference)) {
          found.computedGlobalReads.push(reference);
          for (const intrinsic of PATCHABLE as ReadonlySet<PatchableIntrinsic>) {
            found.escapes.add(intrinsic);
            mayPatch(intrinsic, node);
          }
        }
        if (DYNAMIC_CODE_NAMES.has(name) && !isPrototypeReadOrOperand(reference) && !isMemberStore(reference))
          found.dynamicCodeReferences.push(reference);
      }
      const namesGlobalObject =
        name !== undefined && GLOBAL_OBJECT_NAMES.has(name) && !(ts.isIdentifier(node) && ownNames.has(name));
      if (node.kind === ts.SyntaxKind.ThisKeyword || namesGlobalObject) {
        const reference = node as ts.Expression;
        if (!isInertIntrinsicUse(reference)) found.globalObjectEscapes.push(node);
        found.namesGlobalObject ||= !ts.isTypeOfExpression(outermost(reference).parent);
        found.readsGlobalObjectBack ||= isReadBack(reference);
      }
      const written = writtenName(node);
      if (written !== undefined) {
        found.writtenNames.add(written);
        if (!ts.isIdentifier(node)) found.writtenMemberNames.add(written);
      }
      found.unspelledWrite ||= installsUnspelledMember(node);
      if (storesComputedKey(node)) found.computedStoreKeys.push(node.argumentExpression);
      found.unspelledChange ||= changesUnspelledMember(node) || removesUnspelledMember(node);
      if (ts.isPropertyAccessExpression(node)) {
        const ofObject =
          ARRAY_ITERATOR_METHODS.has(node.name.text) && isObjectConstructor(node.expression, isUndeclaredInFile);
        if (ofObject) found.objectIterationStatic = true;
        else found.memberNames.add(node.name.text);
      }
      if (ts.isStringLiteralLike(node)) found.memberNames.add(node.text);
      if (ts.isStringLiteralLike(node) || (ts.isIdentifier(node) && !isMemberName(node)))
        found.spelledNames.add(node.text);
      const created = createdFrom(node);
      if (created !== undefined) found.createPrototypes.push(created);
      const text = nameText(node);
      if (
        ts.isWithStatement(node) ||
        (text !== undefined && REFLECTIVE_NAMES.has(text) && !isObservedConstructor(node))
      ) {
        found.reflective.push(node);
      }
      forEachChild(node, visit);
    };
    visit(sourceFile);
    // `String` handed to a realm array method as its callback is only called, unless that method may not be the realm's.
    const handedOn = (method: string): boolean =>
      found.mayPatch.has("Array") ||
      found.mayPatch.has("Function") ||
      found.writtenNames.has(method) ||
      found.writtenNames.has("call");
    for (const { at, intrinsic, method } of callbacks) if (handedOn(method)) mayPatch(intrinsic, at);
    cache.set(sourceFile, use);
  }
  return use;
}

/**
 * `Array` for `Array.prototype`, and for a member of that name on any object
 * (`globalThis.Array.prototype`, `this["Array"].prototype`); each other
 * patchable intrinsic likewise. `qualified` is anything but the bare name.
 */
function prototypeOwner(
  expression: ts.PropertyAccessExpression,
): { readonly intrinsic: PatchableIntrinsic; readonly qualified: boolean } | undefined {
  if (expression.name.text !== "prototype") return undefined;
  const name = referencedName(skipOuterExpressions(expression.expression));
  if (name === undefined || !PATCHABLE.has(name)) return undefined;
  return { intrinsic: name as PatchableIntrinsic, qualified: !ts.isIdentifier(expression.expression) };
}

/** (#9076) After `const window = …` at the top level, no code of the file names the global object by that name. */
const ownLexicalNames = (sourceFile: ts.SourceFile): ReadonlySet<string> =>
  new Set(scriptGlobalLexicalNames(sourceFile).flatMap((name) => (isAmbientDeclaration(name) ? [] : [name.text])));

/**
 * The name `node` reads: an identifier that reads a binding, or a member of
 * any object by a literal name (`o.String`, `o["String"]`). A global reached
 * through any object counts, since the walk cannot tell which object is the
 * global one.
 */
function referencedName(node: ts.Node): string | undefined {
  if (ts.isIdentifier(node)) return isValueReference(node) ? node.text : undefined;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (!ts.isElementAccessExpression(node)) return undefined;
  const key = skipOuterExpressions(node.argumentExpression);
  return ts.isStringLiteralLike(key) ? key.text : undefined;
}

/** (#10710) `x["Function"] = 16`, as in the code of an enum, gives a member that name and reads none. */
const isMemberStore = (node: ts.Expression): boolean => !ts.isIdentifier(node) && isStoreOnlyTarget(node);

/** `receiver` is the global `Object`, as `isGlobal` answers a name: a member read off it is a static. */
export const isObjectConstructor = (receiver: ts.Expression, isGlobal: (name: ts.Identifier) => boolean): boolean =>
  ts.isIdentifier(receiver) && receiver.text === "Object" && isGlobal(receiver);

/** An identifier that reads a binding: not a declared name, a member or property name, a label or a type. */
export function isValueReference(identifier: ts.Identifier): boolean {
  const parent = identifier.parent;
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  if (isBindingSiteName(identifier) || (parent as { readonly name?: ts.Node }).name === identifier) return false;
  return !(
    ts.isQualifiedName(parent) ||
    isTypePosition(identifier) ||
    ts.isLabeledStatement(parent) ||
    ts.isBreakOrContinueStatement(parent)
  );
}

/** The `Array.prototype` methods whose first argument is a callback they only call (§23.1.3). */
const ARRAY_CALLBACK_METHODS: ReadonlySet<string> = new Set([
  "every",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flatMap",
  "forEach",
  "map",
  "reduce",
  "reduceRight",
  "some",
  "sort",
]);

/**
 * The method, when `reference` is the callback of a borrowed realm array
 * method, `Array.prototype.<m>.call(o, reference, …)` (assert.js maps with
 * `String`): the method only calls it, as `String(v)` would.
 */
function arrayCallbackMethod(reference: ts.Expression): string | undefined {
  const use = outermost(reference);
  const call = use.parent;
  if (!ts.isCallExpression(call) || call.arguments[1] !== use) return undefined;
  const callee = skipOuterExpressions(call.expression);
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "call") return undefined;
  const method = skipOuterExpressions(callee.expression);
  if (!ts.isPropertyAccessExpression(method) || !ARRAY_CALLBACK_METHODS.has(method.name.text)) return undefined;
  const prototype = skipOuterExpressions(method.expression);
  return ts.isPropertyAccessExpression(prototype) && prototypeOwner(prototype)?.intrinsic === "Array"
    ? method.name.text
    : undefined;
}

/**
 * The member a use of the constructor `reference` reads by name; `undefined` for a use that may hand the constructor to
 * code of the program, and nothing for one that surely does not: a call, `new`, `typeof`, a strict comparison, the right
 * side of `instanceof`. The left side is an argument of the right one's
 * `Symbol.hasInstance`, and a loose comparison converts the constructor by its methods.
 */
function constructorUse(reference: ts.Expression): readonly (string | undefined)[] {
  const use = outermost(reference);
  const user = use.parent;
  const member = memberOn(reference);
  if (member) return [referencedName(member)];
  if (ts.isTypeOfExpression(user)) return [];
  if ((ts.isCallExpression(user) || ts.isNewExpression(user)) && user.expression === use) return [];
  if (!ts.isBinaryExpression(user)) return [undefined];
  const operator = user.operatorToken.kind;
  const isHarmless =
    operator === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    operator === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    (operator === ts.SyntaxKind.InstanceOfKeyword && user.right === use);
  return isHarmless ? [] : [undefined];
}

/** `Function.prototype…`, or a `typeof`, `instanceof` or equality operand: a read that runs no code. */
function isPrototypeReadOrOperand(reference: ts.Expression): boolean {
  const use = outermost(reference);
  const user = use.parent;
  if (ts.isPropertyAccessExpression(user) && user.expression === use && user.name.text === "prototype") return true;
  return isOperandUse(user);
}

/**
 * A use that neither stores nor hands the object on: the callee of a call or
 * `new`, the object of a member access (a computed key only as a literal other
 * than `"prototype"`), and a `typeof`, `instanceof` or equality operand.
 */
export function isInertIntrinsicUse(reference: ts.Expression): boolean {
  const use = outermost(reference);
  const user = use.parent;
  if ((ts.isCallExpression(user) || ts.isNewExpression(user)) && user.expression === use) return true;
  if (ts.isPropertyAccessExpression(user) && user.expression === use) return true;
  if (ts.isElementAccessExpression(user) && user.expression === use) {
    const key = skipOuterExpressions(user.argumentExpression);
    return (ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)) && key.text !== "prototype";
  }
  return isOperandUse(user);
}

/** Whether the member read off the global object `reference` can be, or answer, that object. */
function isReadBack(reference: ts.Expression): boolean {
  const user = outermost(reference).parent;
  const name = ts.isPropertyAccessExpression(user)
    ? user.name.text
    : ts.isElementAccessExpression(user) && ts.isStringLiteralLike(user.argumentExpression)
      ? user.argumentExpression.text
      : undefined;
  return name === "valueOf" || (name !== undefined && GLOBAL_OBJECT_NAMES.has(name));
}

/** A `typeof`, `instanceof` or equality operand. */
export function isOperandUse(user: ts.Node): boolean {
  if (ts.isTypeOfExpression(user)) return true;
  return (
    ts.isBinaryExpression(user) &&
    (user.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword || EQUALITY_OPERATORS.has(user.operatorToken.kind))
  );
}

/** (#8551) The initializer of the module-level `const` `key` names, where the file binds the name only there. */
function constInitializer(key: ts.Identifier): ts.Expression | undefined {
  for (const statement of key.getSourceFile().statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
    const declaration = statement.declarationList.declarations.find(
      ({ name }) => ts.isIdentifier(name) && name.text === key.text,
    );
    if (declaration) return bindingIsUniqueAndNeverWritten(key, declaration) ? declaration.initializer : undefined;
  }
  return undefined;
}

/**
 * (#8551) `key` spells a name no provided global has, or a Symbol, directly or through a `const`: a program's own slot
 * on the global object. A key this misjudges (a replaced `Symbol`) gives no wrong answer: the read of a global aborts.
 */
function spellsOwnGlobalKey(key: ts.Expression): boolean {
  const named = skipOuterExpressions(key);
  const value = (ts.isIdentifier(named) && constInitializer(named)) || named;
  const k = skipOuterExpressions(value);
  if (ts.isStringLiteralLike(k)) return !isProvidedGlobalName(k.text);
  const symbol = ts.isCallExpression(k) ? k.expression : k;
  const owner = ts.isPropertyAccessExpression(symbol) ? symbol.expression : symbol;
  return isConstantKey(k) || (owner !== k && ts.isIdentifier(owner) && owner.text === "Symbol");
}

/**
 * (#8551) `node` is the `globalThis` of a read by a key the source does not spell (`globalThis[name]`), which may answer
 * any global: every built-in escapes there without being named. A compound assignment's target is no such read: it aborts.
 */
function isComputedGlobalRead(node: ts.Node): node is ts.Identifier {
  if (!ts.isIdentifier(node) || node.text !== "globalThis") return false;
  const use = outermost(node);
  const access = use.parent;
  return (
    ts.isElementAccessExpression(access) &&
    access.expression === use &&
    !isConstantKey(access.argumentExpression) &&
    !spellsOwnGlobalKey(access.argumentExpression) &&
    !isOwnWriteTarget(access)
  );
}

/** The text of an identifier or a literal member key (`o["k"]`), if `node` is one. */
function nameText(node: ts.Node): string | undefined {
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) return node.text;
  return undefined;
}

/**
 * The name `node` stores into, deletes or defines: `x.k = v`, `delete x.k`, `k = v`, `Object.defineProperty(x, "k", …)`,
 * (#8005) `Reflect.set(x, "k", v)`, `Reflect.deleteProperty(x, "k")`.
 */
function writtenName(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return isOwnWriteTarget(node) ? node.name.text : undefined;
  if (ts.isElementAccessExpression(node)) {
    return isOwnWriteTarget(node) ? nameText(skipOuterExpressions(node.argumentExpression)) : undefined;
  }
  if (ts.isIdentifier(node)) return isOwnWriteTarget(node) ? node.text : undefined;
  if (!ts.isCallExpression(node)) return undefined;
  const callee = node.expression;
  const defined = ts.isPropertyAccessExpression(callee) ? DEFINED_KEY.get(callee.name.text) : undefined;
  const key = node.arguments[defined ?? 1];
  const defines = defined !== undefined || reflectKeyedWrite(callee) !== undefined;
  return defines && key !== undefined ? nameText(key) : undefined;
}

/** (#8005) The Reflect functions that write a member by a key operand, by what the write does to the member. */
const REFLECT_KEYED_WRITERS: Readonly<Record<string, "installs" | "removes">> = {
  set: "installs",
  deleteProperty: "removes",
};

/**
 * What `node`, `Reflect.set` or `Reflect.deleteProperty` (by any spelling {@link referencedName} reads), does to the
 * member it writes, if it is one.
 */
function reflectKeyedWrite(node: ts.Node): "installs" | "removes" | undefined {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return undefined;
  const name = referencedName(node);
  return name !== undefined && Object.hasOwn(REFLECT_KEYED_WRITERS, name) && isReflect(node.expression)
    ? REFLECT_KEYED_WRITERS[name]
    : undefined;
}

/** The global `Reflect`, through wrappers. */
const isReflect = (node: ts.Expression): boolean => referencedName(skipOuterExpressions(node)) === "Reflect";

/** `node` is the name of a member read or write (`o.<name>`), not a spelling of the name itself. */
function isMemberName(node: ts.Identifier): boolean {
  return ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
}

/** The names that define a member by a key operand, and the operand's index. */
const DEFINED_KEY: ReadonlyMap<string, number> = new Map([
  ["defineProperty", 1],
  ["__defineGetter__", 0],
  ["__defineSetter__", 0],
]);
/** {@link DEFINED_KEY}'s names, and the one that defines members by a map's keys. */
const DEFINE_NAMES: ReadonlySet<string> = new Set([...DEFINED_KEY.keys(), "defineProperties"]);

/**
 * A member may be installed under a name the source does not spell, other than by a store `x[e] = v`
 * ({@link PrototypeUse.computedStoreKeys}):
 *   - a computed literal key `{ [e]: v }` whose `e` is no constant;
 *   - `defineProperty`, (#8725) `__defineGetter__`, `__defineSetter__` or (#8005) `Reflect.set` called directly (by any
 *     spelling the walk reads: `Object.defineProperty`,
 *     `Object["defineProperty"]`) with a key that is no constant, or reached
 *     any other way (an alias, `.call`, `.apply`), and `defineProperties`
 *     reached other than as a direct call; (#8005) `Reflect` itself other than
 *     as the object of a member with a literal name or `typeof Reflect`;
 *   - a mention of a built-in that makes keys from data or an exotic object:
 *     `Proxy`, `fromEntries`, (#9450) `getOwnPropertyDescriptors`, whose map `defineProperties` takes, and `JSON` other than `typeof JSON` and
 *     `JSON.stringify` (assert.js's value formatter).
 */
function installsUnspelledMember(node: ts.Node): boolean {
  if (definesUnspelledMember(node)) return true;
  if (ts.isComputedPropertyName(node)) return !isConstantKey(node.expression);
  const name = referencedName(node);
  if (name === undefined || DEFINE_NAMES.has(name) || reflectKeyedWrite(node) === "installs") return false;
  if (name === "Reflect" && ts.isIdentifier(node)) {
    const member = memberOn(node);
    return !isTypeofOperand(node) && (member === undefined || referencedName(member) === undefined);
  }
  if (name === "Proxy" || name === "fromEntries" || name === DESCRIPTORS_READ) return true;
  if (name !== "JSON") return false;
  const use = outermost(node as ts.Expression);
  const user = use.parent;
  return !(
    isTypeofOperand(node as ts.Expression) ||
    (ts.isPropertyAccessExpression(user) && user.expression === use && user.name.text === "stringify")
  );
}

/** `node` (through wrappers) is the operand of `typeof`. */
const isTypeofOperand = (node: ts.Expression): boolean => ts.isTypeOfExpression(outermost(node).parent);

/** The store `x[e] = v` whose `e` is no constant. */
const storesComputedKey = (node: ts.Node): node is ts.ElementAccessExpression =>
  ts.isElementAccessExpression(node) && isStoreTarget(node) && !isConstantKey(node.argumentExpression);

/** A member of an object which exists may be written under a name the source does not spell. */
const changesUnspelledMember = (node: ts.Node): boolean => storesComputedKey(node) || definesUnspelledMember(node);

/** The second route of {@link installsUnspelledMember}: a definition by a key or a map. */
function definesUnspelledMember(node: ts.Node): boolean {
  const name = referencedName(node);
  if (name === undefined || !(DEFINE_NAMES.has(name) || reflectKeyedWrite(node) === "installs")) return false;
  const use = outermost(node as ts.Expression);
  const call = use.parent;
  if (!ts.isCallExpression(call) || call.expression !== use) return true;
  return name !== "defineProperties" && isUnspelledKey(call, DEFINED_KEY.get(name) ?? 1);
}

/** `delete x[e]` and `Reflect.deleteProperty(x, e)` whose `e` is no constant. */
function removesUnspelledMember(node: ts.Node): boolean {
  if (ts.isElementAccessExpression(node))
    return ts.isDeleteExpression(outermost(node).parent) && !isConstantKey(node.argumentExpression);
  if (!ts.isCallExpression(node) || reflectKeyedWrite(node.expression) !== "removes") return false;
  return isUnspelledKey(node, 1);
}

/** The key operand of `call` is no constant, or a spread at or before it may hand in any. */
function isUnspelledKey(call: ts.CallExpression, index: number): boolean {
  if (call.arguments.slice(0, index + 1).some(ts.isSpreadElement)) return true;
  const key = call.arguments[index];
  return key !== undefined && !isConstantKey(key);
}

/** What a mention of `Object.create` (by any spelling the walk reads) makes from: its prototype, `null` if not called. */
function createdFrom(node: ts.Node): ts.Expression | null | undefined {
  if (!(ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))) return undefined;
  if (referencedName(node) !== "create" || referencedName(skipOuterExpressions(node.expression)) !== "Object") {
    return undefined;
  }
  const use = outermost(node);
  const call = use.parent;
  return ts.isCallExpression(call) && call.expression === use ? (call.arguments[0] ?? null) : null;
}

/** A property key fixed by the source: a literal, a signed number, or the global `undefined` / `NaN` / `Infinity`. */
function isConstantKey(key: ts.Expression): boolean {
  const k = skipOuterExpressions(key);
  if (ts.isStringLiteralLike(k) || ts.isNumericLiteral(k) || isUnshadowedGlobalConstant(k)) return true;
  if (k.kind === ts.SyntaxKind.TrueKeyword || k.kind === ts.SyntaxKind.FalseKeyword) return true;
  if (k.kind === ts.SyntaxKind.NullKeyword) return true;
  return (
    ts.isPrefixUnaryExpression(k) &&
    (k.operator === ts.SyntaxKind.MinusToken || k.operator === ts.SyntaxKind.PlusToken) &&
    ts.isNumericLiteral(k.operand)
  );
}

/** `target` is itself what a store or `delete` writes, not a member's object or name (`x` and `k` in `x.k = v`). */
function isOwnWriteTarget(target: ts.Expression): boolean {
  const use = outermost(target);
  if (ts.isPropertyAccessExpression(use.parent) || ts.isElementAccessExpression(use.parent)) return false;
  return isStoreTarget(target) || ts.isDeleteExpression(use.parent);
}

/**
 * `x.constructor` used only as an identity (`x.constructor !== C`) or for its
 * `name`, as assert.js's `assert.throws` reads it: neither reaches a prototype.
 */
export function isObservedConstructor(name: ts.Node): boolean {
  const access = name.parent;
  if (!ts.isIdentifier(name) || name.text !== "constructor" || !ts.isPropertyAccessExpression(access)) return false;
  if (access.name !== name) return false;
  const use = outermost(access);
  const user = use.parent;
  if (ts.isBinaryExpression(user)) return EQUALITY_OPERATORS.has(user.operatorToken.kind);
  return (
    ts.isPropertyAccessExpression(user) &&
    user.expression === use &&
    user.name.text === "name" &&
    !isStoreTarget(user) &&
    !ts.isDeleteExpression(outermost(user).parent)
  );
}

/** `node` with the parentheses and type wrappers around it. */
function outermost(node: ts.Expression): ts.Expression {
  let current = node;
  while (ts.isExpression(current.parent) && skipOuterExpressions(current.parent) !== current.parent) {
    current = current.parent;
  }
  return current;
}

/** The member access whose object is `prototype` (through wrappers), if any. */
export function memberOn(
  prototype: ts.Expression,
): ts.PropertyAccessExpression | ts.ElementAccessExpression | undefined {
  const object = outermost(prototype);
  const member = object.parent;
  return member &&
    (ts.isPropertyAccessExpression(member) || ts.isElementAccessExpression(member)) &&
    member.expression === object
    ? member
    : undefined;
}

/** #1719's set: `<P>.k = v`, `delete <P>.k`, `Object.defineProperty(<P>, …)` / `defineProperties`. */
function isLegacyWrite(prototype: ts.PropertyAccessExpression): boolean {
  const member = memberOn(prototype);
  if (member) {
    const user = member.parent;
    if (ts.isBinaryExpression(user) && user.operatorToken.kind === ts.SyntaxKind.EqualsToken && user.left === member) {
      return true;
    }
    return ts.isDeleteExpression(outermost(member).parent);
  }
  const call = prototype.parent;
  if (!ts.isCallExpression(call) || call.arguments[0] !== prototype) return false;
  const callee = call.expression;
  return (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "Object" &&
    (callee.name.text === "defineProperty" || callee.name.text === "defineProperties")
  );
}

/** The prototype is only the object of a member read: not stored into, deleted, or called on. */
function isPlainMemberRead(prototype: ts.PropertyAccessExpression): boolean {
  const member = memberOn(prototype);
  if (!member) return false;
  const use = outermost(member);
  const user = use.parent;
  if (ts.isDeleteExpression(user)) return false;
  if (ts.isCallExpression(user) && user.expression === use) return false;
  if (ts.isTaggedTemplateExpression(user) && user.tag === use) return false;
  return !isStoreTarget(member);
}
