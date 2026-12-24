// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 O1) Whether an identifier reads the global built-in its name names, unchanged: the checker's symbol is
 * declared in lib files only (#7350: or by an expando statement on it; (#7608) for `globalThis`, the checker's own
 * symbol, which no file declares), no source declares a binding of that name at
 * any level (a `var`, `let`, `const`, `function`, `class`, parameter, pattern element, import, enum, namespace, …:
 * the checker resolves a script's top-level `function Object(){}` reference to the lib's symbol, so the declaration is
 * looked for by name), and no source assigns the name:
 * `Object = …`, a compound assignment, `++` / `--`, `delete`, a destructuring target, or a write through a
 * global-object alias (`globalThis.Object = …`).
 * The one answer for "this is the global `Object`" of the native statics' call form and of the flow rule beside it.
 * (#7350) Its second answer is the member rule ({@link foldsBuiltinMember}): whether a fold of a writable member of
 * the name still reads the built-in's.
 */
import { annexBBlockFunctions, cancelledAnnexBReadHasNoEnclosingBinding } from "../../shared/annexb-block-functions.js";
import { opensVarScope } from "../../shared/var-scopes.js";
import { resolvesInFunctionVarEnvironment, resolvesToSourceBinding } from "../analysis/ast-scope.js";
import { ts } from "../../ts-api.js";
import {
  sourceComputedGlobalReads,
  sourceDirectEvalCallees,
  sourceMayWriteBindingUnseen,
  sourceMayWriteGlobalObject,
  sourceMayWriteUnspelledMember,
} from "../../shared/intrinsic-prototype-writes.js";
import { isValuelessGlobalVar, type RepeatedGlobals } from "../../shared/var-declaration-lists.js";
import { makeIrAmbientBindingPredicate } from "../modules/module-bindings.js";
import { literalFieldName } from "../objects/literal-field-name.js";
import {
  identifierValueSymbol,
  isNonReferenceName,
  occurrenceIsWriteTarget,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { keyValues } from "../objects/key-values.js";
import { isExactMathCallee } from "./math-method-table.js";
import {
  memberWrites,
  nameKeyValues,
  objectCreateCallee,
  realmMemberFacts,
  type MemberWrite,
  type NameBinding,
} from "./realm-member-writes.js";
import {
  REALM_GLOBAL_NAMES,
  inheritedGlobalKey,
  realmConstructorId,
  realmGlobalMayHold,
  realmObjectOf,
} from "../program/builtin-prototype-keys.js";
import { globalNamesByKey } from "./global-names-by-key.js";
import { libraryGlobals, ownSources, perPart } from "../realm-library/program-parts.js";

/** The names a global-object alias reaches the global bindings through. */
export const GLOBAL_ALIASES: ReadonlySet<string> = new Set(["globalThis", "global", "window", "self"]);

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

const isAssignment = (kind: ts.SyntaxKind): boolean =>
  kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;

/** The names an assignment target writes: identifiers of a destructuring pattern, a global alias's member. */
function targetNames(written: ts.Expression, into: Set<string>): void {
  // (#7350 B3a) A type assertion (`(String as any) = …`) writes what it asserts, like a parenthesis.
  const target = skipOuterExpressions(written);
  if (ts.isIdentifier(target)) into.add(target.text);
  else if (ts.isPropertyAccessExpression(target)) {
    const object = skipOuterExpressions(target.expression);
    if (object.kind === ts.SyntaxKind.ThisKeyword || (ts.isIdentifier(object) && GLOBAL_ALIASES.has(object.text)))
      into.add(target.name.text);
  } else if (ts.isArrayLiteralExpression(target))
    target.elements.forEach((element) => targetNames(ts.isSpreadElement(element) ? element.expression : element, into));
  else if (ts.isObjectLiteralExpression(target))
    for (const property of target.properties) {
      if (ts.isShorthandPropertyAssignment(property)) into.add(property.name.text);
      else if (ts.isPropertyAssignment(property)) targetNames(property.initializer, into);
      else if (ts.isSpreadAssignment(property)) targetNames(property.expression, into);
    }
  else if (ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    targetNames(target.left, into);
}

const FRESH: NameBinding = { kind: "fresh" };
const ANY: NameBinding = { kind: "any" };

/**
 * The declarations whose `name` binds no value: a member key, a type, an export name, a meta property. Soundness rests
 * on one invariant: the list never holds a kind that binds a value. A kind missing from it only costs precision (its
 * name records `any`); a value-binding kind added to it would let that name hold a value the scan never sees. An enum
 * member is not listed: inside its enum's body it is a bare-name binding (`enum E { A = …, B = o[A] }`). In
 * `tests/issue-7350-slice1-expando-escape.test.ts`, the #7628 stop rows of an enum, an enum member, a namespace and
 * `import p = require(…)` fail when their kind is listed here (the guard of the invariant), and the CTL row of an
 * interface and a type alias fails when those leave it (the list's precision).
 */
const BINDS_NO_VALUE: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.PropertyAssignment,
  ts.SyntaxKind.ShorthandPropertyAssignment,
  ts.SyntaxKind.PropertyDeclaration,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor,
  ts.SyntaxKind.PropertySignature,
  ts.SyntaxKind.MethodSignature,
  ts.SyntaxKind.InterfaceDeclaration,
  ts.SyntaxKind.TypeAliasDeclaration,
  ts.SyntaxKind.TypeParameter,
  ts.SyntaxKind.PropertyAccessExpression,
  ts.SyntaxKind.ExportSpecifier,
  ts.SyntaxKind.NamespaceExport,
  ts.SyntaxKind.MetaProperty,
  ts.SyntaxKind.JsxAttribute,
  ts.SyntaxKind.ImportAttribute,
]);

/** A variable of a for-in / for-of head: it holds the loop's values, whatever its (Annex B) initializer. */
function isLoopHeadVariable(declaration: ts.VariableDeclaration): boolean {
  const list = declaration.parent;
  return (ts.isForInStatement(list.parent) || ts.isForOfStatement(list.parent)) && list.parent.initializer === list;
}

/**
 * The binding `name` declares, or `undefined` when it declares none. A function or class name is `fresh`, a variable
 * with an initializer outside a loop head stores it, and every other declaration (a parameter, a pattern element, a
 * `catch` variable, an import, an enum, a namespace, …) may hold any value.
 */
function declaredBinding(name: ts.Identifier): NameBinding | undefined {
  const declaration = name.parent;
  if (!("name" in declaration) || declaration.name !== name || BINDS_NO_VALUE.has(declaration.kind)) return undefined;
  if (
    ts.isFunctionDeclaration(declaration) ||
    ts.isFunctionExpression(declaration) ||
    ts.isClassDeclaration(declaration) ||
    ts.isClassExpression(declaration)
  )
    return FRESH;
  if (ts.isVariableDeclaration(declaration) && declaration.initializer && !isLoopHeadVariable(declaration))
    return { kind: "initializer", value: declaration.initializer };
  return ANY;
}

/** A declared name can still affect value analysis without introducing a global binding. A declaration inside a
 * function or static block never does; a function declaration's own name is bound in its parent, so the walk starts there. In a
 * Script, a block-scoped declaration has a lexical home in its block, loop head or catch, a function or class
 * expression binds its name only inside itself, and an Annex B block function enters the variable environment only
 * through an effective var copy. */
export function mayIntroduceGlobal(name: ts.Identifier): boolean {
  const declaration = name.parent;
  if (ts.findAncestor(declaration.parent, opensVarScope)) return false;
  if (ts.isFunctionExpression(declaration) || ts.isClassExpression(declaration)) return false;
  if (ts.isFunctionDeclaration(declaration))
    return !annexBBlockFunctions(name.getSourceFile()).some((fn) => fn.declaration === declaration && !fn.writesVar);
  let binding: ts.Node = declaration;
  while (ts.isBindingElement(binding) || ts.isArrayBindingPattern(binding) || ts.isObjectBindingPattern(binding))
    binding = binding.parent;
  if (!ts.isVariableDeclaration(binding)) return true;
  if (ts.isCatchClause(binding.parent)) return false;
  const list = binding.parent;
  return (
    !(list.flags & ts.NodeFlags.BlockScoped) ||
    (ts.isVariableStatement(list.parent) && ts.isSourceFile(list.parent.parent))
  );
}

/** The value an assignment `x op= e` stores in `x`: `e` through a chain of `=`, `e` for a logical assignment. */
function assignedValue(assignment: ts.BinaryExpression): ts.Expression {
  switch (assignment.operatorToken.kind) {
    case ts.SyntaxKind.EqualsToken: {
      const right = skipOuterExpressions(assignment.right);
      return ts.isBinaryExpression(right) && right.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ? assignedValue(right)
        : assignment.right;
    }
    case ts.SyntaxKind.BarBarEqualsToken:
    case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
    case ts.SyntaxKind.QuestionQuestionEqualsToken:
      return assignment.right;
    default:
      return assignment;
  }
}

/** Reading the same bare binding before PutValue cannot create it if it was absent. */
function isSelfAssignment(assignment: ts.BinaryExpression): boolean {
  const target = skipOuterExpressions(assignment.left);
  const value = skipOuterExpressions(assignment.right);
  return ts.isIdentifier(target) && ts.isIdentifier(value) && target.text === value.text;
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

/** (#8832) `reference` is the object of a dot member the program writes: `X.k = …`, `X.k++`, `delete X.k`, `[X.k] = …`. */
function writesMember(reference: ts.Identifier): boolean {
  const member = outermostParenthesized(reference).parent;
  return ts.isPropertyAccessExpression(member) && occurrenceIsWriteTarget(member);
}

/**
 * One walk over `sourceFiles`: `bindings`, every binding and assignment of a name, by text ({@link declaredBinding},
 * the implicit `arguments` of every function that is no arrow function, assignments, `++` / `--`, `delete` and for-in /
 * for-of targets); `declarations`, per source, the declared names that can introduce a global binding
 * ({@link mayIntroduceGlobal}); `stores`, the writes that can; `escaped`, every name some reference of which lets its
 * value escape ({@link keepsValue}); `written`, every name whose member some reference writes ({@link writesMember});
 * `writes`, the stores and definitions they make (`memberWrites`); `createCallees`, the `Object` of every
 * `Object.create(…)` call. A declaration in `repeated` binds nothing.
 */
function bindingFacts(
  sourceFiles: readonly ts.SourceFile[],
  repeated: RepeatedGlobals,
): {
  readonly bindings: ReadonlyMap<string, readonly NameBinding[]>;
  readonly stores: ReadonlySet<string>;
  readonly declarations: ReadonlyMap<ts.SourceFile, ReadonlySet<string>>;
  readonly escaped: ReadonlySet<string>;
  readonly written: ReadonlySet<string>;
  readonly writes: readonly MemberWrite[];
  readonly createCallees: readonly ts.Identifier[];
} {
  const bindings = new Map<string, NameBinding[]>();
  const stores = new Set<string>();
  const declarations = new Map<ts.SourceFile, Set<string>>();
  let declared: Set<string>;
  const escaped = new Set<string>();
  const written = new Set<string>();
  const writes: MemberWrite[] = [];
  const createCallees: ts.Identifier[] = [];
  const bind = (name: string, binding: NameBinding, introduces?: Set<string>): void => {
    introduces?.add(name);
    const list = bindings.get(name);
    if (list) list.push(binding);
    else bindings.set(name, [binding]);
  };
  const targetsAny = (target: ts.Expression, introduces = true): void => {
    const names = new Set<string>();
    targetNames(target, names);
    names.forEach((name) => bind(name, ANY, introduces ? stores : undefined));
  };
  const assigns = (target: ts.Expression, value: ts.Expression, introduces: boolean): void => {
    const name = skipOuterExpressions(target);
    if (ts.isIdentifier(name))
      bind(
        name.text,
        { kind: "assigned", value },
        introduces && !resolvesInFunctionVarEnvironment(name) ? stores : undefined,
      );
    else targetsAny(target, introduces);
  };
  const visit = (node: ts.Node): void => {
    // A type names no value; `extends X` is an expression and is visited.
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
    if (ts.isIdentifier(node)) {
      const binding = repeated.has(node.parent) ? undefined : declaredBinding(node);
      if (binding) bind(node.text, binding, mayIntroduceGlobal(node) ? declared : undefined);
      if (!isNonReferenceName(node)) {
        if (!keepsValue(node)) escaped.add(node.text);
        else if (writesMember(node)) written.add(node.text);
      }
    }
    memberWrites(node, (write) => writes.push(write));
    const createCallee = ts.isCallExpression(node) ? objectCreateCallee(node) : undefined;
    if (createCallee) createCallees.push(createCallee);
    if (ts.isFunctionLike(node) && !ts.isArrowFunction(node) && "body" in node && node.body)
      bind("arguments", ANY, declared);
    if (ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind))
      assigns(
        node.left,
        assignedValue(node),
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken && !isSelfAssignment(node),
      );
    else if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
    )
      assigns(node.operand, node, false);
    else if (ts.isDeleteExpression(node)) targetsAny(node.expression, false);
    else if (
      (ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
      !ts.isVariableDeclarationList(node.initializer)
    )
      targetsAny(node.initializer);
    ts.forEachChild(node, visit);
  };
  for (const file of sourceFiles) {
    declared = new Set<string>();
    declarations.set(file, declared);
    visit(file);
    // (#8551) A read by a computed name may answer any built-in.
    if (sourceComputedGlobalReads(file).length) REALM_GLOBAL_NAMES.forEach((name) => escaped.add(name));
  }
  return { bindings, stores, declarations, escaped, written, writes, createCallees };
}

/**
 * (#8532) Whether a read by key in `sourceFile` (`a["val" + "ues"]`, a pattern's computed key) may be of a member of
 * `names`. What the names of its keys hold is taken from this file alone, and may be anything where the global object
 * can be written under a name the file does not spell.
 */
export function mayReadByKey(sourceFile: ts.SourceFile, names: ReadonlySet<string>): boolean {
  // A repeated global (#7672) as a key is a function's or a namespace's text, no member's name either way.
  const { bindings, writes } = bindingFacts([sourceFile], NO_REPEATED);
  const spelled = new Set(writes.flatMap((write) => ("key" in write && write.key !== undefined ? [write.key] : [])));
  const namesKnown = sourceMayWriteGlobalObject(sourceFile) ? undefined : nameKeyValues(bindings, spelled);
  return writes.some((write) => {
    if (!("computedKey" in write)) return false;
    const values = keyValues(write.computedKey, namesKnown);
    return values === undefined || [...values].some((value) => typeof value === "string" && names.has(value));
  });
}

/**
 * How a read of a name the program binds nowhere resolves (§9.1.1.4 the global Environment Record, whose object record
 * is the global object): `"absent"` where no code can create it, so `typeof` is "undefined" and a read throws a
 * ReferenceError; `"global-object"` where code may create it as a property of the global object, so the read asks that
 * object when it runs (§9.1.1.2.1 HasBinding is HasProperty); (#7586) `"object-prototype"` for a key the global object
 * inherits from `Object.prototype` ({@link inheritedGlobalKey}) under the proof of `"absent"`: no code can shadow or
 * replace it, so the read is that built-in property's value. Where code may, the read has no answer here.
 */
export type UnboundGlobalName = "absent" | "global-object" | "object-prototype";

interface BuiltinGlobalFacts {
  readonly binds: (name: string) => boolean;
  readonly pristine: (identifier: ts.Identifier) => boolean;
  readonly mayWriteKey: (name: string, closedSites: ReadonlySet<ts.Node>) => boolean;
  readonly unboundGlobal: (
    closedSites: ReadonlySet<ts.Node>,
    created: readonly string[],
    lexicalEvalSources?: ReadonlySet<ts.SourceFile>,
  ) => (identifier: ts.Identifier) => UnboundGlobalName | undefined;
  readonly foldsBuiltinMember: (identifier: ts.Identifier) => boolean;
  readonly mayReadComputedKey: (name: string) => boolean;
  readonly globalNames: GlobalNamesByKey;
}

/**
 * (#8679) The built-in globals stored on the global object for the keys the source spells beside it
 * (`global-names-by-key.ts`), and those of them a bare reference reads from that object, since code may write the key.
 */
export interface GlobalNamesByKey {
  readonly stored: ReadonlySet<string>;
  readonly live: ReadonlySet<string>;
}

const NO_SITES: ReadonlySet<ts.Node> = new Set();

const NO_REPEATED: RepeatedGlobals = new Map();

const programFacts = new WeakMap<readonly ts.SourceFile[], WeakMap<RepeatedGlobals, BuiltinGlobalFacts>>();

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
  const { bindings, stores, declarations, written, writes, createCallees, ...found } = bindingFacts(
    sourceFiles,
    repeated,
  );
  const stored = globalNamesByKey(sourceFiles);
  const live = new Set<string>();
  const escaped = new Set([...found.escaped, ...stored]);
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
  const pristine = (identifier: ts.Identifier) =>
    !live.has(identifier.text) &&
    !bindings.has(identifier.text) &&
    (libOnly(identifier) || (undeclaredByLib(identifier) && noUser(identifier)) || typeOnlyInLib(identifier));
  // An `Object.create(…)` result is fresh while `create` folds: `Object` pristine and never escaping, `create` unwritten.
  const createIsBuiltin = !escaped.has("Object") && !written.has("Object") && createCallees.every(pristine);
  const { writtenKeys, writesArraysByKey, ambiguousGlobalReads, unspelledReadKeys } = realmMemberFacts(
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
  for (const name of stored) if (mayWriteKey(name, NO_SITES)) live.add(name);
  let globalsMayEscape: boolean | undefined;
  // The TS binder can expose a cancelled block function as a global in another Script.
  // Its declaration still belongs to that other Script's block, never this read's scope.
  const hasBinding = (id: ts.Identifier): boolean => {
    const symbol = checker.getSymbolAtLocation(id);
    if (!symbol) return false;
    return (
      !symbol.declarations?.length ||
      !symbol.declarations.every(
        (d) =>
          ts.isFunctionDeclaration(d) &&
          !!d.name &&
          d.getSourceFile() !== id.getSourceFile() &&
          sourceFiles.includes(d.getSourceFile()) &&
          !mayIntroduceGlobal(d.name),
      )
    );
  };
  const facts: BuiltinGlobalFacts = {
    binds: (name) => bindings.has(name),
    pristine,
    mayWriteKey,
    unboundGlobal: (closedSites, created, lexicalEvalSources) => {
      // A discarded eval certified to bind names only lexically cannot publish any of its
      // declarations. Its stores and property writes still participate in the whole-program proof.
      const visible = new Set(stores);
      for (const [file, names] of declarations)
        if (!lexicalEvalSources?.has(file)) for (const name of names) visible.add(name);
      return (identifier) => {
        const name = identifier.text;
        const file = identifier.getSourceFile();
        const inherited = inheritedGlobalKey(name);
        const unbound =
          !visible.has(name) &&
          (!resolvesToSourceBinding(identifier) || cancelledAnnexBReadHasNoEnclosingBinding(identifier)) &&
          !(lexicalEvalSources?.has(file) && declarations.get(file)?.has(name)) &&
          (inherited || live.has(name) || !realmGlobalMayHold(name)) &&
          // (#7978, #8403) A name the realm does not hold (`realmGlobalMayHold` above) is unbound where only the lib
          // declares it: a provided global the realm leaves out (`Float16Array`), or a host's (`document`).
          (!hasBinding(identifier) || libOnly(identifier)) &&
          sourceFiles.includes(file);
        if (!unbound) return undefined;
        const unwritten =
          !live.has(name) &&
          writtenKeys?.has("__proto__") === false &&
          !(globalsMayEscape ??= sourceFiles.some(sourceMayWriteGlobalObject)) &&
          !mayWriteKey(name, closedSites);
        // A compound or update write of a resolvable inherited name creates its own global property, so the
        // inherited answer also needs the name unbound and unassigned everywhere, as `pristine` does.
        if (inherited) return unwritten && !bindings.has(name) ? "object-prototype" : undefined;
        if (unwritten && !created.includes(name)) return "absent";
        return enclosingScopeMayBindUnseen(identifier, closedSites) ? undefined : "global-object";
      };
    },
    foldsBuiltinMember: (identifier) => {
      const member = identifier.parent;
      return (
        ts.isPropertyAccessExpression(member) &&
        member.expression === identifier &&
        writtenKeys?.has(member.name.text) === false &&
        !escaped.has(identifier.text) &&
        (!(written.has(identifier.text) || writesArraysByKey) || isExactMathCallee(member)) &&
        pristine(identifier)
      );
    },
    mayReadComputedKey: (name) => unspelledReadKeys?.has(name) !== false,
    globalNames: { stored, live },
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
  lexicalEvalSources?: ReadonlySet<ts.SourceFile>,
): (identifier: ts.Identifier) => UnboundGlobalName | undefined {
  const created = libraryGlobals(sourceFiles);
  return perPart(sourceFiles, (part) =>
    builtinGlobalFacts(checker, part).unboundGlobal(closedSites, created, lexicalEvalSources),
  );
}

/**
 * (#8004) Whether a scope between `identifier` and the global environment may gain a binding no source spells: an
 * enclosing `with` statement's object, or the variable environment of an enclosing function (or the Script) that a
 * direct eval of unseen text declares into (§19.2.1.3 EvalDeclarationInstantiation). An indirect eval's `var` and
 * function declarations become properties of the global object, which the read asks at run time.
 */
function enclosingScopeMayBindUnseen(identifier: ts.Identifier, closedSites: ReadonlySet<ts.Node>): boolean {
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

/** (#8679) The {@link GlobalNamesByKey} of the program's own sources. */
export function programGlobalNames(checker: ts.TypeChecker, sourceFiles: readonly ts.SourceFile[]): GlobalNamesByKey {
  return builtinGlobalFacts(checker, ownSources(sourceFiles)).globalNames;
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

/**
 * (#8754) The catalog id of the built-in `expr` reads off the global object by a literal key (`globalThis.Map`), where
 * no source binds the name and no code may write the key; `isGlobalObject` answers for the object of the access.
 */
export function unchangedGlobalMember(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  closedSites: ReadonlySet<ts.Node>,
  isGlobalObject: (object: ts.Expression) => boolean,
): (expr: ts.Expression) => string | undefined {
  const { binds, mayWriteKey } = builtinGlobalFacts(checker, sourceFiles);
  return (expr) => {
    if (!ts.isPropertyAccessExpression(expr) && !ts.isElementAccessExpression(expr)) return undefined;
    const name = literalFieldName(expr);
    if (name === undefined || !isGlobalObject(skipOuterExpressions(expr.expression))) return undefined;
    const id = (realmConstructorId(name) ?? realmObjectOf(name))?.id;
    return id === undefined || binds(name) || mayWriteKey(name, closedSites) ? undefined : id;
  };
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
 * covers every argument list folds ({@link isExactMathCallee}); any other (`Math.hypot(…)`, `JSON.stringify(v)`, whose
 * direct form answers no `undefined`) goes through the realm, which runs calls the direct forms refuse. The writes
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
): (identifier: ts.Identifier) => boolean {
  return perPart(sourceFiles, (part) => builtinGlobalFacts(checker, part, repeated).foldsBuiltinMember);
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
