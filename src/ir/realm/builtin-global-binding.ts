// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 O1) Whether an identifier reads the global built-in its name names, unchanged: the checker's symbol is
 * declared in lib files only (#7350: or by an expando statement on it; (#8961) or missing, for `Iterator`; (#7608) for
 * `globalThis`, the checker's own symbol, which no file declares), no source declares a binding of that name that may
 * be the global one (the checker resolves a script's top-level `function Object(){}` reference to the lib's symbol, so
 * the declaration is looked for by name; (#8806) a local or a module's own binding stands for itself alone), and no source assigns the global:
 * `Object = …`, a compound assignment, `++` / `--`, `delete`, a destructuring target, or a write through a
 * global-object alias (`globalThis.Object = …`).
 * The one answer for "this is the global `Object`" of the native statics' call form and of the flow rule beside it.
 * (#7350) Its second answer is the member rule ({@link foldsBuiltinMember}): whether a fold of a writable member of
 * the name still reads the built-in's.
 */
import { isPrivateName } from "../eval/written-names.js";
import { IrUnsupportedError } from "../outcomes.js";
import { cancelledAnnexBReadHasNoEnclosingBinding } from "../../shared/annexb-block-functions.js";
import { asksOnlyTruth } from "../analysis/condition-position.js";
import { resolvesToNonGlobalBinding, resolvesToSourceBinding } from "../analysis/ast-scope.js";
import { isTypeofOperand } from "../bindings/identifier-read.js";
import { isModuleSourceFile } from "../../shared/is-strict-function.js";
import { nodesOf } from "../../shared/syntax-nodes.js";
import { ts } from "../../ts-api.js";
import {
  sourceComputedGlobalReads,
  sourceDirectEvalCallees,
  sourceMayWriteBindingUnseen,
  runsAfterUnseenCode,
  sourceMayWriteGlobalObject,
  sourceMayWriteUnspelledMember,
  sourceNamesGlobalObject,
  sourceRunsUnseenCode,
} from "../../shared/intrinsic-prototype-writes.js";
import type { LibraryRole } from "../program/prepared-contracts.js";
import {
  GLOBAL_FUNCTION_IDS,
  GLOBAL_OBJECT_ID,
  OBJECT_STATIC_NAMES,
} from "../../runtime/contracts/native-realm-catalog.js";
import { scriptGlobalLexicalNames } from "../../shared/script-lexical-names.js";
import { isValuelessGlobalVar, type RepeatedGlobals } from "../../shared/var-declaration-lists.js";
import { checkerOracleOf, makeIrAmbientBindingPredicate } from "../modules/module-bindings.js";
import { literalFieldName } from "../objects/literal-field-name.js";
import {
  identifierValueSymbol,
  isNonReferenceName,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { ANY, declaredBinding, mayIntroduceGlobal } from "./declared-name-binding.js";
import { mayWriteGlobal, nameWrites } from "./name-writes.js";
import { type CallsInSight, callsInSight } from "../functions/calls-in-sight.js";
import { keyValues, type NameKnowledge } from "../objects/key-values.js";
import { isDirectMathCallee } from "./math-method-table.js";
import {
  memberWrites,
  writesMember,
  nameKeyValues,
  objectCreateCallee,
  realmMemberFacts,
  type MemberWrite,
  type NameBinding,
} from "./realm-member-writes.js";
import {
  HELD_GLOBALS,
  REALM_GLOBAL_NAMES,
  inheritedGlobalKey,
  isObjectPrototypeName,
  realmConstructorId,
  realmGlobalMayHold,
  realmObjectOf,
} from "../program/builtin-prototype-keys.js";
import {
  argumentKeys,
  askedMemberKey,
  computedKeys,
  memberKey,
  describedKeys,
  keysReplacedByName,
  namesBesideGlobalObject,
  namesOfOtherRealms,
  patternKeys,
} from "./global-names-by-key.js";
import { memberIsRealms, prototypesArePristine } from "./pristine-prototypes.js";
import { isMathUnreached } from "./unreached-math.js";
import { isValueBridgeFile } from "../../shared/contracts/value-bridge-abi.js";
import { globalsReplacedAround, libraryGlobals, ownSources, perPart } from "../realm-library/program-parts.js";

/**
 * (#7608) `node` reads the global object through the unchanged `globalThis`, as a value: the read #7609's script-level
 * `this` shares (`dyn.global_object`). `isPristineGlobal` is this module's pristine rule.
 */
export function readsGlobalThisObject(
  node: ts.Node,
  isPristineGlobal: (identifier: ts.Identifier) => boolean,
): node is ts.Identifier {
  return ts.isIdentifier(node) && node.text === "globalThis" && !isNonReferenceName(node) && isPristineGlobal(node);
}

/**
 * (#7350) `reference`, a reference to a name, keeps the value inside the name: it is a callee (`X(v)`, `new X(v)`), the
 * object of a dot member (`X.k`, `X.k(…)`; a store or `delete` of `X.k` is {@link writesMember}'s), a `typeof` operand
 * or the right side of `instanceof`. Anything else (an argument, an initializer, an element access, a property value, an
 * export) lets the value escape.
 */
function keepsValue(reference: ts.Identifier): boolean {
  const use = outermostParenthesized(reference);
  const parent = use.parent;
  if (ts.isCallExpression(parent) || ts.isNewExpression(parent) || ts.isTypeOfExpression(parent))
    return parent.expression === use;
  if (ts.isBinaryExpression(parent))
    return parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword && parent.right === use;
  return ts.isPropertyAccessExpression(parent);
}

/** What one walk over the sources finds of the names they bind, write and use. */
interface BindingFacts {
  /** Every binding and write of a name, by text; the implicit `arguments` of a function that is no arrow included. */
  readonly bindings: ReadonlyMap<string, readonly NameBinding[]>;
  /** (#8806) The names whose global a declaration or a write may replace. */
  readonly rebound: ReadonlySet<string>;
  /** The names a write may create as a global: `rebound` without `x += …`, `x++`, `delete x`, `x = x`
   * and a member of the global object. */
  readonly stores: ReadonlySet<string>;
  /** Per source, the declared names that can introduce a global binding ({@link mayIntroduceGlobal}). */
  readonly declarations: ReadonlyMap<ts.SourceFile, ReadonlySet<string>>;
  /** Every name some reference of which lets its value escape ({@link keepsValue}). */
  readonly escaped: ReadonlySet<string>;
  /** Every name whose member some reference writes ({@link writesMember}). */
  readonly written: ReadonlySet<string>;
  /** The stores and definitions of members (`memberWrites`). */
  readonly writes: readonly MemberWrite[];
  /** The `Object` of every `Object.create(…)` call. */
  readonly createCallees: readonly ts.Identifier[];
}

const NO_CALLS: CallsInSight = new Map();

/** The facts of `sourceFiles`. A declaration in `repeated` binds nothing. */
function bindingFacts(
  sourceFiles: readonly ts.SourceFile[],
  repeated: RepeatedGlobals,
  calls: CallsInSight,
): BindingFacts {
  const bindings = new Map<string, NameBinding[]>();
  const rebound = new Set<string>();
  const stores = new Set<string>();
  const declarations = new Map<ts.SourceFile, Set<string>>();
  const escaped = new Set<string>();
  const written = new Set<string>();
  const writes: MemberWrite[] = [];
  const createCallees: ts.Identifier[] = [];
  const bind = (name: string, binding: NameBinding): void => {
    const list = bindings.get(name);
    if (list) list.push(binding);
    else bindings.set(name, [binding]);
  };
  const visitFile = (file: ts.SourceFile): void => {
    const declared = new Set<string>();
    declarations.set(file, declared);
    // A module's top level is a scope of its own.
    const globalNames = isModuleSourceFile(file) ? [declared] : [declared, rebound];
    const visitName = (name: ts.Identifier): void => {
      const binding = repeated.has(name.parent) ? undefined : declaredBinding(name, calls);
      if (binding) {
        bind(name.text, binding);
        if (mayIntroduceGlobal(name)) for (const names of globalNames) names.add(name.text);
      }
      if (isNonReferenceName(name)) return;
      if (!keepsValue(name)) escaped.add(name.text);
      else if (writesMember(name)) written.add(name.text);
    };
    const visit = (node: ts.Node): void => {
      // A type names no value; `extends X` is an expression and is visited.
      if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
      if (ts.isIdentifier(node)) visitName(node);
      memberWrites(node, (write) => writes.push(write));
      const createCallee = ts.isCallExpression(node) ? objectCreateCallee(node) : undefined;
      if (createCallee) createCallees.push(createCallee);
      if (ts.isFunctionLike(node) && !ts.isArrowFunction(node) && "body" in node && node.body) {
        bind("arguments", ANY);
      }
      for (const { name, binding, creates } of nameWrites(node)) {
        bind(name.text, binding);
        if (!mayWriteGlobal(name)) continue;
        rebound.add(name.text);
        // A write of the global object's property leaves the name unbound: a read of it asks that object.
        if (creates && !ts.isPropertyAccessExpression(name.parent)) stores.add(name.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    for (const name of globalsReplacedAround(file)) rebound.add(name);
    // (#8551) A read by a computed name may answer any built-in.
    if (sourceComputedGlobalReads(file).length) REALM_GLOBAL_NAMES.forEach((name) => escaped.add(name));
  };
  sourceFiles.forEach(visitFile);
  return { bindings, rebound, stores, declarations, escaped, written, writes, createCallees };
}

/**
 * (#8532) Whether a read by key in `sourceFile` (`a["val" + "ues"]`, a pattern's computed key) may be of a member of
 * `names`. What the names of its keys hold is taken from this file alone, and may be anything where the global object
 * can be written under a name the file does not spell.
 */
export function mayReadByKey(sourceFile: ts.SourceFile, names: ReadonlySet<string>): boolean {
  // A repeated global (#7672) as a key is a function's or a namespace's text, no member's name either way.
  const facts = bindingFacts([sourceFile], NO_REPEATED, NO_CALLS);
  const namesKnown = namesHeld([sourceFile], facts);
  return facts.writes.some((write) => {
    if (!("computedKey" in write)) return false;
    const values = keyValues(write.computedKey, namesKnown);
    return values === undefined || [...values].some((value) => typeof value === "string" && names.has(value));
  });
}

/**
 * What the names of `files` hold, a parameter included where all calls of its function in the whole program are in
 * sight. Nothing where the global object can be written under a name that these files do not spell.
 */
export function knownNames(
  checker: ts.TypeChecker,
  files: readonly ts.SourceFile[],
  program: readonly ts.SourceFile[],
): NameKnowledge | undefined {
  return namesHeld(files, bindingFacts(files, NO_REPEATED, callsInSight(checker, program)));
}

function namesHeld(
  files: readonly ts.SourceFile[],
  { bindings, writes }: Pick<BindingFacts, "bindings" | "writes">,
): NameKnowledge | undefined {
  if (files.some(sourceMayWriteGlobalObject)) return undefined;
  const spelled = new Set(writes.flatMap((write) => ("key" in write && write.key !== undefined ? [write.key] : [])));
  // A local name can be that of a global which other code reads.
  return nameKeyValues(bindings, spelled, { isGlobal: (name) => !resolvesToSourceBinding(name) });
}

/**
 * How a read of a name the program binds nowhere resolves (§9.1.1.4 the global Environment Record, whose object record
 * is the global object): `"absent"` where no code can create it, so `typeof` is "undefined" and a read throws a
 * ReferenceError; `"global-object"` where code may create it as a property of the global object, so the read asks that
 * object when it runs (§9.1.1.2.1 HasBinding is HasProperty), (#9169) a property of `Object.prototype` that code may
 * shadow there included; (#7586) `"object-prototype"` for a key the global object
 * inherits from `Object.prototype` ({@link inheritedGlobalKey}) under the proof of `"absent"`: no code can shadow or
 * replace it, so the read is that built-in property's value; (#9090) `"object-prototype-property"` for such a key where
 * code may write it on `Object.prototype` but names the global object nowhere, so nothing shadows the key there and the
 * read asks `Object.prototype` when it runs. "Nowhere" is where a read of the name could see it: a module's own names
 * bind in that module.
 */
export type UnboundGlobalName = "absent" | "global-object" | "object-prototype" | "object-prototype-property";

interface BuiltinGlobalFacts {
  readonly rebinds: (name: string) => boolean;
  /** The global functions a write may replace ({@link replacesGlobalFunction}). */
  readonly replacesFunction: (name: string) => boolean;
  readonly pristine: (identifier: ts.Identifier) => boolean;
  readonly mayWriteKey: (name: string, closedSites: ReadonlySet<ts.Node>) => boolean;
  readonly unboundGlobal: (
    closedSites: ReadonlySet<ts.Node>,
    created: readonly string[],
  ) => (identifier: ts.Identifier) => UnboundGlobalName | undefined;
  readonly foldsBuiltinMember: (identifier: ts.Identifier, keepsObjectKeys: boolean) => boolean;
  readonly mayReadComputedKey: (name: string) => boolean;
  readonly globalNames: GlobalNamesByKey;
}

/**
 * (#8679) The built-in globals stored on the global object for the keys the source spells beside it
 * (`global-names-by-key.ts`) or (#8762) because it writes them (`globalThis.Symbol = …`), and those of them a bare
 * reference reads from that object, since code may write the key.
 */
export interface GlobalNamesByKey {
  readonly stored: ReadonlySet<string>;
  readonly live: ReadonlySet<string>;
  /**
   * (#9588) Those a Script declares and the source reads both off another realm's global object, for whose sake the
   * built-in is stored, and off the program's own, where the declaration's value belongs.
   */
  readonly contested: ReadonlySet<string>;
}

const NO_SITES: ReadonlySet<ts.Node> = new Set();

const NO_REPEATED: RepeatedGlobals = new Map();

const programFacts = new WeakMap<readonly ts.SourceFile[], WeakMap<RepeatedGlobals, BuiltinGlobalFacts>>();

/**
 * Whether `declaration` is a write of `this.name` or `globalThis.name`, by which TypeScript declares the name at a
 * script's top: it is a property of the global object and no binding.
 */
export function isGlobalPropertyWrite(declaration: ts.Declaration, name: string): boolean {
  const written: ts.Node = ts.isBinaryExpression(declaration) ? declaration.left : declaration;
  if (!ts.isPropertyAccessExpression(written) || written.name.text !== name) return false;
  const object = written.expression;
  return object.kind === ts.SyntaxKind.ThisKeyword || (ts.isIdentifier(object) && object.text === "globalThis");
}

/**
 * The facts for the program of `sourceFiles`, built once per source list and set of repeated globals. An expando statement on the name
 * (`X.k = v;`, `Object.defineProperty(X, "k", d);`) binds nothing, so the name stays pristine
 * (`makeIrAmbientBindingPredicate`'s `"every-but-expando"`); it writes `k`, so `X.k` does not fold. The second passes
 * `X` as an argument, so no other member folds; the first leaves the exact Math calls (#8832).
 */
function builtinGlobalFacts(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  declared: RepeatedGlobals = NO_REPEATED,
): BuiltinGlobalFacts {
  const repeated = declared.size > 0 ? declared : NO_REPEATED;
  let byRepeated = programFacts.get(sourceFiles);
  if (!byRepeated) programFacts.set(sourceFiles, (byRepeated = new WeakMap()));
  const known = byRepeated.get(repeated);
  if (known) return known;
  const libOnly = makeIrAmbientBindingPredicate(checker, "every-but-expando", repeated);
  const { bindings, rebound, stores, declarations, written, writes, createCallees, ...found } = bindingFacts(
    sourceFiles,
    repeated,
    callsInSight(checker, sourceFiles),
  );
  // (#8762) A built-in the program replaces by a write is an ordinary property too. (#8897) The property of a name the
  // Script declares is the declaration's.
  const scripts = sourceFiles.filter((file) => !isModuleSourceFile(file));
  const declaredByScript = (name: string): boolean => scripts.some((file) => declarations.get(file)?.has(name));
  // A `let`, `const` or `class` makes no property (§16.1.7 step 16): the built-in's stays beside it.
  const lexical = new Set(scripts.flatMap(scriptGlobalLexicalNames).map(({ text }) => text));
  const spelled = namesBesideGlobalObject(
    checker,
    sourceFiles,
    HELD_GLOBALS,
    argumentKeys,
    askedMemberKey,
    patternKeys,
    keysReplacedByName(sourceFiles),
    describedKeys,
  );
  const replacedOf = (builtIns: ReadonlyMap<string, unknown>): Set<string> =>
    new Set([...rebound].filter((name) => builtIns.has(name) && !lexical.has(name) && !declaredByScript(name)));
  const live = replacedOf(HELD_GLOBALS);
  // (#9812) The realm seeds each global function's property, so a name of one is live without being asked for.
  const liveFunctions = replacedOf(GLOBAL_FUNCTION_IDS);
  const isBuiltinsProperty = (name: string): boolean => lexical.has(name) || !declaredByScript(name);
  const own = new Set([...[...spelled].filter(isBuiltinsProperty), ...live]);
  const computed = namesBesideGlobalObject(checker, sourceFiles, HELD_GLOBALS, computedKeys(sourceFiles));
  const askedByComputedKey = [...computed].filter(isBuiltinsProperty);
  const ofOtherRealms = namesOfOtherRealms(sourceFiles);
  const declaredBuiltins = new Set([...ofOtherRealms].filter((name) => !own.has(name) && declaredByScript(name)));
  const contested =
    declaredBuiltins.size > 0
      ? namesBesideGlobalObject(checker, sourceFiles, declaredBuiltins, argumentKeys, memberKey, patternKeys)
      : declaredBuiltins;
  const escaped = new Set([...found.escaped, ...own, ...askedByComputedKey]);
  // (#7608) The lib declares no `globalThis` and (#7672) no `undefined`: the checker's own symbol has no declaration,
  // which `no-user` accepts. An `undefined` without a symbol is in a `with` body, whose object may hold the name.
  const noUser = makeIrAmbientBindingPredicate(checker, "no-user", repeated);
  const undeclaredByLib = (identifier: ts.Identifier) =>
    identifier.text === "globalThis" ||
    (identifier.text === "undefined" && checker.getSymbolAtLocation(identifier) !== undefined);
  // (#8961) The lib declares `Iterator` as a type only, so its value has no symbol; nor has any name in a `with` body.
  const typeOnlyInLib = (identifier: ts.Identifier) =>
    identifier.text === "Iterator" &&
    identifierValueSymbol(checker, identifier) === undefined &&
    ts.findAncestor(identifier, ts.isWithStatement) === undefined;
  // The checker does not resolve a name to the var an Annex B block function makes in its function. What a script's
  // global scope binds is `rebound`, or a repeated `var X;` that binds nothing (#7672).
  const readsLocal = (identifier: ts.Identifier): boolean =>
    bindings.has(identifier.text) && resolvesToNonGlobalBinding(identifier);
  const pristine = (identifier: ts.Identifier) =>
    !live.has(identifier.text) &&
    !rebound.has(identifier.text) &&
    !readsLocal(identifier) &&
    (libOnly(identifier) || (undeclaredByLib(identifier) && noUser(identifier)) || typeOnlyInLib(identifier));
  // An `Object.create(…)` result is fresh while `create` folds: `Object` pristine and never escaping, `create` unwritten.
  const createIsBuiltin = !escaped.has("Object") && !written.has("Object") && createCallees.every(pristine);
  const { writtenKeys, storeKeys, writesArraysByKey, ambiguousGlobalReads, unspelledReadKeys } = realmMemberFacts(
    writes,
    bindings,
    createIsBuiltin,
  );
  const mayWriteKey = (name: string, closedSites: ReadonlySet<ts.Node>): boolean =>
    ambiguousGlobalReads ||
    writtenKeys?.has(name) !== false ||
    sourceFiles.some(
      (file) =>
        sourceMayWriteUnspelledMember(file) ||
        sourceMayWriteBindingUnseen(file, name, { memberWritesOnly: true, closedSites }),
    );
  // One answer per program, before any caller's closed sites are known: literal code counts as code that may write.
  for (const name of own) if (mayWriteKey(name, NO_SITES)) live.add(name);
  let globalsMayEscape: boolean | undefined;
  // (#8781) Another realm's names are only stored: no bare name reads them, and every member write of the program's
  // own global object, which could change one, stops (`js.object.set`), so none is live or escaped. (#9730) So does a
  // write of a name only a computed key asks for: the bare name stays the built-in, as fast as without that key.
  const stored = new Set([...own, ...askedByComputedKey, ...ofOtherRealms]);
  let mathIsUnreached: boolean | undefined;
  const isUnreached = (name: string): boolean =>
    name === "Math" && (mathIsUnreached ??= isMathUnreached(sourceFiles, stored));
  // (#10446) Computed reads can obscure the written keys. Array.isArray
  // can also fold if no read exposes the constructor and no writer can name the method.
  let keepsArrayTest: boolean | undefined;
  let noStaticStores: boolean | undefined;
  const stableStatics = () =>
    (noStaticStores ??= !!storeKeys && !OBJECT_STATIC_NAMES.some((key) => storeKeys.has(key)));
  const keepsMember = (name: string, member: ts.PropertyAccessExpression, keepsObjectKeys: boolean): boolean => {
    if (escaped.has(name)) return false;
    const stableReceiver = !written.has(name) && !writesArraysByKey;
    // A computed read may hide a writer. Only accept the independent proof for the precise static.
    if (stableReceiver && keepsObjectKeys && name === "Object" && member.name.text === "keys" && !writtenKeys)
      return stableStatics();
    const untouched =
      writtenKeys?.has(member.name.text) === false && stableReceiver && (name !== "Object" || stableStatics());
    if (name === "Array" && member.name.text === "isArray")
      return (keepsArrayTest ??= untouched
        ? !sourceFiles.some((file) => sourceRunsUnseenCode(file))
        : writtenKeys === undefined &&
          !written.has(name) &&
          memberIsRealms("isArray", sourceFiles, () => false) &&
          prototypesArePristine("Array", sourceFiles, () => false));
    return untouched || (writtenKeys?.has(member.name.text) === false && isDirectMathCallee(member));
  };
  const hasBinding = (id: ts.Identifier): boolean => {
    const symbol = identifierValueSymbol(checker, id);
    if (!symbol) return false;
    // (#10105) TypeScript invents a declarationless symbol for an unbound JS require call.
    // (#10307) Inside a function and under typeof, in modules and scripts alike, the name is looked up at execution.
    // Other top-level uses still need linking.
    if (!symbol.declarations?.length)
      return symbol.name !== "require" || !(isTypeofOperand(id) || ts.findAncestor(id, ts.isFunctionLike));
    return symbol.declarations.some((d) => {
      const file = d.getSourceFile();
      if (file.isDeclarationFile || isGlobalPropertyWrite(d, id.text)) return false;
      // The checker can expose a cancelled block function in another Script as a global.
      if (ts.isFunctionDeclaration(d) && d.name && file !== id.getSourceFile() && sourceFiles.includes(file))
        return mayIntroduceGlobal(d.name);
      return true;
    });
  };
  const isLive = (name: string): boolean => live.has(name) || liveFunctions.has(name);
  const facts: BuiltinGlobalFacts = {
    rebinds: (name) => rebound.has(name),
    replacesFunction: (name) => liveFunctions.has(name),
    pristine,
    mayWriteKey,
    unboundGlobal: (closedSites, created) => {
      const visible = new Set(stores);
      // (#9090) A module's names are bound in that module alone, (#9243) but for the texts of its direct evals. Those
      // are sources of the graph that are no modules, and a Script is not told from them.
      const visibleInTexts = new Set<string>();
      for (const [file, names] of declarations) {
        const isModule = isModuleSourceFile(file);
        if (isModule && sourceDirectEvalCallees(file).length === 0) continue;
        for (const name of names) (isModule ? visibleInTexts : visible).add(name);
      }
      return (identifier) => {
        const name = identifier.text;
        const file = identifier.getSourceFile();
        const inherited = inheritedGlobalKey(name);
        const declaredHere = declarations.get(file)?.has(name) === true;
        const unbound =
          (!resolvesToSourceBinding(identifier) || cancelledAnnexBReadHasNoEnclosingBinding(identifier)) &&
          // (#8762) A live name's write goes to the property the read asks for.
          (isLive(name) ||
            (!visible.has(name) &&
              (isModuleSourceFile(file) || !visibleInTexts.has(name)) &&
              !declaredHere &&
              (inherited || !realmGlobalMayHold(name)) &&
              // (#8403) A name the realm does not hold (`realmGlobalMayHold` above) is unbound where only the lib
              // declares it: a host's (`document`).
              (!hasBinding(identifier) || libOnly(identifier)))) &&
          sourceFiles.includes(file);
        if (!unbound) return undefined;
        const unwritten =
          !runsAfterUnseenCode(file) &&
          !isLive(name) &&
          writtenKeys?.has("__proto__") === false &&
          !(globalsMayEscape ??= sourceFiles.some(sourceMayWriteGlobalObject)) &&
          !mayWriteKey(name, closedSites);
        if (inherited) {
          // A compound or update write of a resolvable inherited name creates its own global property, so every
          // inherited answer also needs the name unbound and unassigned everywhere, as `pristine` does.
          if (rebound.has(name)) return undefined;
          if (unwritten) return "object-prototype";
          const mayShadow = sourceFiles.some(
            (source) => sourceNamesGlobalObject(source) || sourceRunsUnseenCode(source, closedSites),
          );
          if (!mayShadow) return "object-prototype-property";
          return isObjectPrototypeName(name) && !evalMayDeclareAround(identifier, closedSites)
            ? "global-object"
            : undefined;
        }
        if (unwritten && !created.includes(name)) return "absent";
        const mayBindUnseen = isLive(name) ? evalMayDeclareAround : enclosingScopeMayBindUnseen;
        return mayBindUnseen(identifier, closedSites) ? undefined : "global-object";
      };
    },
    foldsBuiltinMember: (identifier, keepsObjectKeys) => {
      const member = identifier.parent;
      return (
        ts.isPropertyAccessExpression(member) &&
        member.expression === identifier &&
        !runsAfterUnseenCode(identifier.getSourceFile()) &&
        // (#10220) The compiler's own files mean the built-in, whatever the program stores.
        (isValueBridgeFile(identifier.getSourceFile().fileName) ||
          isUnreached(identifier.text) ||
          keepsMember(identifier.text, member, keepsObjectKeys)) &&
        pristine(identifier)
      );
    },
    mayReadComputedKey: (name) => unspelledReadKeys?.has(name) !== false,
    globalNames: { stored, live, contested },
  };
  byRepeated.set(repeated, facts);
  return facts;
}

/**
 * How a name nothing in the closed source graph binds resolves ({@link UnboundGlobalName}): absent where no code can
 * create it as a global property, (#8373) a realm library's included. `closedSites` are the callees of the literal dynamic-code sites whose texts are
 * sources of the graph (#7487): they run no code the graph does not hold.
 */
export function unboundProgramGlobal(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  closedSites: ReadonlySet<ts.Node>,
): (identifier: ts.Identifier) => UnboundGlobalName | undefined {
  const created = libraryGlobals(sourceFiles);
  return perPart(sourceFiles, (part) => builtinGlobalFacts(checker, part).unboundGlobal(closedSites, created));
}

/**
 * (#8004) Whether a scope between `identifier` and the global environment may gain a binding no source spells: an
 * enclosing `with` statement's object, or the variable environment of an enclosing function (or the Script) that a
 * direct eval of unseen text declares into (§19.2.1.3 EvalDeclarationInstantiation). An indirect eval's `var` and
 * function declarations become properties of the global object, which the read asks at run time.
 */
function enclosingScopeMayBindUnseen(identifier: ts.Identifier, closedSites: ReadonlySet<ts.Node>): boolean {
  if (isPrivateName(identifier.text)) return false;
  return !!ts.findAncestor(identifier, ts.isWithStatement) || evalMayDeclareAround(identifier, closedSites);
}

/** (#8135) Whether a direct eval of unseen text may declare a `var` in a variable scope enclosing `identifier`. */
export function evalMayDeclareAround(identifier: ts.Identifier, closedSites: ReadonlySet<ts.Node>): boolean {
  const scopes = new Set(ancestorScopes(identifier));
  return sourceDirectEvalCallees(identifier.getSourceFile()).some(
    (callee) => !closedSites.has(callee) && scopes.has(ancestorScopes(callee)[0]!),
  );
}

/** The variable scopes enclosing `node`, innermost first: each function, then the source file. */
function ancestorScopes(node: ts.Node): ts.Node[] {
  const scopes: ts.Node[] = [];
  for (let current = node.parent; current; current = current.parent)
    if (ts.isFunctionLike(current) || ts.isSourceFile(current)) scopes.push(current);
  return scopes;
}

/** (#8496) Whether a read by key (`o[k]`, a pattern's computed key) in the sources whose key is no literal may evaluate it to `name`. */
export function mayReadComputedKey(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
): (name: string) => boolean {
  return builtinGlobalFacts(checker, sourceFiles).mayReadComputedKey;
}

/** (#8679) The {@link GlobalNamesByKey} of the program's own sources; a declaration in `repeated` declares nothing. */
export function programGlobalNames(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  repeated: RepeatedGlobals,
): GlobalNamesByKey {
  return builtinGlobalFacts(checker, ownSources(sourceFiles), repeated).globalNames;
}

/** Whether code in the closed program could write this property of the global object through a receiver alias. */
export function mayWriteGlobalKey(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  name: string,
  closedSites: ReadonlySet<ts.Node>,
): boolean {
  return builtinGlobalFacts(checker, ownSources(sourceFiles)).mayWriteKey(name, closedSites);
}

/** (#10129) The built-in globals that code of the program may replace, also by a name it gives the global object. */
export function globalsReplacedBy(checker: ts.TypeChecker, sourceFiles: readonly ts.SourceFile[]): readonly string[] {
  const sources = ownSources(sourceFiles);
  const { globalNames, replacesFunction, mayWriteKey } = builtinGlobalFacts(checker, sources);
  const besideObject = namesBesideGlobalObject(checker, sources, GLOBAL_FUNCTION_IDS, argumentKeys, askedMemberKey);
  const functions = [...GLOBAL_FUNCTION_IDS.keys()].filter(
    (name) => replacesFunction(name) || (besideObject.has(name) && mayWriteKey(name, NO_SITES)),
  );
  return [...globalNames.live, ...functions].sort();
}

/** (#9812) Whether a write that names the global function `name` may replace it: every bare use asks the property. */
export const replacesGlobalFunction = (
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  name: string,
): boolean => builtinGlobalFacts(checker, ownSources(sourceFiles)).replacesFunction(name);

/** Whether a declaration or a write by name may replace the global `name` in the program. */
export const rebindsGlobal = (checker: ts.TypeChecker, sourceFiles: readonly ts.SourceFile[], name: string): boolean =>
  builtinGlobalFacts(checker, ownSources(sourceFiles)).rebinds(name);

/**
 * (#8754) The catalog id of the built-in `expr` reads off the global object by a literal key (`globalThis.Map`), where
 * no script binds the name in the global scope and (#9345) no source writes the key beside that object. A write no source
 * spells there (`o[k] = v`) cannot change the answer: the object does not store the key, so replacing it aborts.
 * The global object is a Script's top-level `this` (`isScriptThis`) or `globalThis`, (#9575) which it holds itself.
 *
 * (#9419) A table of built-ins (`{ Map: globalThis.Map, … }`, as the test262 runner's `createRealm` returns) would hold
 * each of them with its methods in every program that may never read the table: 400 KB and twice the compile time. There
 * a write no source spells still leaves the read without an answer.
 */
export function unchangedGlobalMember(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  closedSites: ReadonlySet<ts.Node>,
  isScriptThis: (node: ts.Node) => boolean,
  isPristineGlobal: (id: ts.Identifier) => boolean,
): (expr: ts.Expression) => string | undefined {
  const { rebinds, globalNames, mayWriteKey } = builtinGlobalFacts(checker, sourceFiles);
  return (expr) => {
    if (!ts.isPropertyAccessExpression(expr) && !ts.isElementAccessExpression(expr)) return undefined;
    const name = literalFieldName(expr);
    if (name === undefined) return undefined;
    const object = skipOuterExpressions(expr.expression);
    if (!isScriptThis(object) && !readsGlobalThisObject(object, isPristineGlobal)) return undefined;
    const id = name === "globalThis" ? GLOBAL_OBJECT_ID : (realmConstructorId(name) ?? realmObjectOf(name))?.id;
    if (id === undefined || rebinds(name) || globalNames.live.has(name)) return undefined;
    // (#9218) An object that stores the key, as another realm's may, takes a write that no source spells beside it.
    return (globalNames.stored.has(name) || isTableEntry(expr)) && mayWriteKey(name, closedSites) ? undefined : id;
  };
}

const isTableEntry = (value: ts.Expression): boolean => ts.isPropertyAssignment(outermostParenthesized(value).parent);

/** (#9345) The built-ins, by name, whose value `sourceFiles` read as a member that `unchangedMember` answers for. */
export function globalMemberValues(
  sourceFiles: readonly ts.SourceFile[],
  unchangedMember: (expr: ts.Expression) => string | undefined,
): ReadonlySet<string> {
  const isMember = (node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression =>
    (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
    unchangedMember(node) !== undefined &&
    !ts.isTypeOfExpression(outermostParenthesized(node).parent) &&
    !asksOnlyTruth(node);
  const members = sourceFiles.filter(sourceNamesGlobalObject).flatMap((file) => nodesOf(file, isMember));
  return new Set(members.map((node) => literalFieldName(node)!));
}

/** The predicate for the program of `sourceFiles`: the identifier reads the unchanged built-in of its name. */
export function pristineBuiltinGlobal(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  repeated?: RepeatedGlobals,
): (identifier: ts.Identifier) => boolean {
  return perPart(sourceFiles, (part) => builtinGlobalFacts(checker, part, repeated).pristine);
}

/**
 * (#7350) The member rule, for the program of `sourceFiles`: `identifier`, the object of a member access `X.k`, is
 * pristine, no reference of `X` lets its value escape ({@link keepsValue}), and no write in the sources may store or
 * define the key `k` on a realm object (`realm-member-writes.ts`). (#8832) Where the program writes another member of
 * `X` by a dot, or (#8890) an array that a constructor made by a key it does not spell, only a call whose direct form
 * covers every argument list folds ({@link isDirectMathCallee}); any other (`Math.hypot(…)`, `JSON.stringify(v)`, whose
 * direct form answers no `undefined`) goes through the realm, which runs calls the direct forms refuse. (#9631) Every
 * member of `Math` folds where no code can hold that object ({@link isMathUnreached}), whatever is written. The writes
 * counted, by key unless their receiver is a fresh value (a literal, a function or class expression, what
 * `Object.create(…)` or an array's constructor answers) or a name only ever bound to one:
 * - a store target `o.k` / `o["k"]` (assignment, compound, `++` / `--`, `delete`, destructuring, for-in / for-of);
 * - a call of `defineProperty`, `defineProperties`, `assign`, `__defineGetter__` or `__defineSetter__` as a member, by
 *   its literal key operands (a computed one is every key);
 * - (#8832) a field of a derived class, whose `this` is whatever object the parent constructor returns;
 * - a call of `getOwnPropertyDescriptors`, `values`, `entries`, or `getOwnPropertyDescriptor` by a key that is no
 *   literal, as a member: as every key of its operand (it hands out a key writer's value).
 * Counted as a write of every key on any object: any other spelling of those names (`var d = Object.defineProperty`,
 * `.call`, a string), `with`, any spelling of `Reflect` (`globalThis.Reflect`, `this["Reflect"]`), and (#7628) a read
 * by a key that is no literal (`Object["define" + "Property"]`, `` Object[`define${p}`] ``, `var {[k]: d} = Object`,
 * `Object[n]` over `getOwnPropertyNames(Object)`) unless its key's values are known and name no key writer
 * (`key-values.ts`; a name is known when every binding of it stores a value the evaluator reads). So no write of `X.k`
 * escapes the count by a route that never spells `X` (`X.prototype.constructor`, `(1).constructor`, `this` in a method
 * `X` inherits, a re-export), and a fold of a writable member (an `Object` static's call form, `Number.isNaN`, a `Math`
 * method, …) reads the built-in, except by the routes below. A non-writable, non-configurable constant
 * (`Number.MAX_VALUE`) folds wherever the name is pristine: a write of it fails.
 * Not yet seen: code the runtime-eval provider or the `Function` constructor runs (#7503); a literal eval site's text
 * (#7363) is a program source and is seen. Not counted: built-ins that write an object's index keys, `length` or
 * `lastIndex` (`Array.prototype.push.call(X, v)`, an array method's species result): no folded member is one, and a
 * constructor's `length` is not writable.
 */
export function foldsBuiltinMember(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  repeated?: RepeatedGlobals,
  keepsObjectKeys = false,
): (identifier: ts.Identifier) => boolean {
  return perPart(sourceFiles, (part) => {
    const facts = builtinGlobalFacts(checker, part, repeated);
    return (id) => facts.foldsBuiltinMember(id, keepsObjectKeys);
  });
}

/**
 * (#8635) A program on a library reads the realm's globals by their names, so a library cannot bind one of them. (#9186)
 * The storage of the library holds each global function, so a program on it cannot declare one.
 */
export function refuseReplacedGlobal(sourceFiles: readonly ts.SourceFile[], role: LibraryRole): void {
  const { stores, declarations } = bindingFacts(sourceFiles, NO_REPEATED, NO_CALLS);
  const declared = [...declarations.values()].flatMap((names) => [...names]);
  const name =
    role === "library"
      ? [...stores, ...declared].find(realmGlobalMayHold)
      : declared.find((held) => GLOBAL_FUNCTION_IDS.has(held));
  if (name !== undefined)
    throw new IrUnsupportedError(
      "type-resolution-unsupported",
      "build",
      `a ${role === "library" ? role : "program on a library"} binds the realm's global '${name}'`,
    );
}

/**
 * (#7354 G1) The first script-level `var` without an initializer declaring a global the realm serves a built-in for
 * (`REALM_GLOBAL_NAMES`): such a `var` binds the global object's existing property (§16.1.7
 * GlobalDeclarationInstantiation), so the name keeps reading the built-in, while this path gives a script `var` its
 * own home starting at `undefined`. The name is no pristine global either (`bindingFacts`); the Prepared path
 * refuses the program by this declaration rather than read either value. A `var` with an initializer replaces the
 * built-in where it runs (a read before it still sees the home's `undefined`: not handled here, as before G1); a `var`
 * inside a function binds a local. (#7672) One in `repeated` has no home, and its name is pristine.
 */
export function scriptVarOfRealmGlobal(
  sourceFiles: readonly ts.SourceFile[],
  repeated: RepeatedGlobals,
): ts.VariableDeclaration | undefined {
  const find = (node: ts.Node): ts.VariableDeclaration | undefined =>
    isValuelessGlobalVar(node) && !repeated.has(node) && REALM_GLOBAL_NAMES.has(node.name.text)
      ? node
      : ts.forEachChild(node, find);
  for (const file of sourceFiles) {
    const found = find(file);
    if (found) return found;
  }
  return undefined;
}
