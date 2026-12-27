// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The declarations of a literal eval text as code of the arrow function that runs it: a function is stored before the
 * first statement, and a declaration of a name that lives outside the text (`eval-name-places.ts`) is a store into it.
 */
import type { ParsedEvalScript } from "../../frontend/eval/script.js";
import { annexBBlockFunctions, type AnnexBBlockFunction } from "../../shared/annexb-block-functions.js";
import { isStoredInto } from "../../shared/binding-writes.js";
import { isVarDeclarationList } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { insertion, nameMark, type TextEdit } from "../../shared/written-over-source.js";
import { collectPatternBindingNames } from "../analysis/ast-scope.js";
import type { NamePlaces } from "./eval-name-places.js";
import { optionalDeclaration, optionalStore } from "./optional-vars.js";
import { namedAs, WRITTEN_NAME_PREFIX, WRITTEN_VALUE } from "./written-names.js";

/** A name of the built-in at a path (`Object.isExtensible`), whatever the program replaces it by. */
export type HeldBuiltin = (path: string) => string;

export interface DeclarationEdits {
  /** What runs before the text's first statement: the instantiation of its declarations (§19.2.1.3). */
  readonly hoisted: readonly string[];
  readonly edits: readonly TextEdit[];
}

/**
 * Undefined where a declaration has no such store. `receiver` is
 * the global object at the call. The global properties of an eval's text are deletable, those of a Script are not:
 * `held` names the built-ins that define them. Where the program `observesGlobalObject`, it may have changed a property
 * that it declares.
 */
export function declarationEdits(
  script: ParsedEvalScript,
  places: NamePlaces,
  receiver: "this" | "globalThis",
  held?: HeldBuiltin,
  observesGlobalObject?: boolean,
): DeclarationEdits | undefined {
  const { sourceFile } = script;
  const functions = new Map<string, string>();
  const edits: TextEdit[] = [];
  /** The names of the text's own that share a list with one from outside. */
  const own = new Set<string>();
  /** The store of a function into the variable environment, where its name may mean another binding at the call. */
  const storePast = (name: string, value: string): string | undefined => {
    const place = places.get(name);
    if (typeof place === "object") return optionalStore(place, value);
    if (place === "past-with") return `${storePastWith(name)}(${value});`;
    if (place === "lexical") return "";
    return place === "hidden" ? `${receiver}.${name} = ${value};` : undefined;
  };
  const visit = (node: ts.Node): boolean => {
    if (ts.isFunctionDeclaration(node) && ts.isSourceFile(node.parent)) {
      const { text } = node.name!;
      // A nested function declaration that code stores into has no lowering, unlike a `var`.
      if (!places.has(text) && !isStoredInto(sourceFile, text)) return true;
      functions.delete(text);
      const value = functionExpression(node, sourceFile);
      const named = namedAs(text).join(value);
      const past = storePast(text, named);
      const stored = past ?? `${places.has(text) ? "" : "var "}${text} = ${value};`;
      functions.set(text, stored);
      edits.push({ pos: node.getStart(sourceFile), end: node.end, text: ";" });
      return true;
    }
    // A class binding read in its TDZ is modelled for a `let` alone.
    if (ts.isClassDeclaration(node) && ts.isSourceFile(node.parent) && namedBefore(node))
      edits.push(insertion(node.getStart(sourceFile), `let ${node.name!.text} = `), insertion(node.end, ";"));
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return true;
    if (ts.isVariableDeclarationList(node) && isVarDeclarationList(node)) {
      const names = node.declarations.flatMap(({ name }) => [...collectPatternBindingNames(name)]);
      if (names.some((name) => places.has(name)) || startsForIn(node)) {
        for (const name of names) if (!places.has(name)) own.add(name);
        edits.push(...storesOf(node, sourceFile));
      }
    }
    return ts.forEachChild(node, (child) => !visit(child)) !== true;
  };
  if (!script.statements.every(visit)) return undefined;
  const setters: string[] = [];
  const blockFunctions = annexBBlockFunctions(sourceFile).filter(
    ({ declaration, writesVar }) => writesVar && places.has(declaration.name.text),
  );
  for (const row of blockFunctions) {
    if (blockFunctions.some((other) => other !== row && other.scope === row.scope)) return undefined;
    const written = blockFunctionEdits(row, sourceFile);
    if (!written) return undefined;
    edits.push(...written);
    const { text } = row.declaration.name;
    const store = storePast(text, WRITTEN_VALUE) ?? `${text} = ${WRITTEN_VALUE};`;
    setters.push(`let ${setterOf(text)} = (${WRITTEN_VALUE}) => { ${store} };`);
  }
  // A `var` that the text creates here is undefined, whatever its name meant before.
  const reset = [...places].flatMap(([name, place]) => {
    if (typeof place === "object") return [optionalDeclaration(place)];
    return place === "own-eval" ? [`${name} = void 0;`] : [];
  });
  const globals = [...places].flatMap(([name, place]) => (place === "global" || place === "hidden" ? [name] : []));
  const checked = observesGlobalObject ? [...places.keys()] : globals;
  // §16.1.7 asks of every name whether it can be declared, then makes the functions, then the `var`s.
  const created = [
    ...(held ? checked.map((name) => checkDeclarable(name, receiver, functions.has(name), held)) : []),
    ...globals.filter((name) => functions.has(name)).map((name) => createFunction(name, receiver, held)),
    ...globals.filter((name) => !functions.has(name)).map((name) => createVar(name, receiver, held)),
  ];
  if (own.size > 0) created.push(`var ${[...own].join(", ")};`);
  return { hoisted: [...reset, ...created, ...functions.values(), ...new Set(setters)], edits };
}

const has = (test: string, global: string, name: string): string => `({}).${test}.call(${global}, "${name}")`;

/** Strict code, which throws the TypeError of a global object that takes no property. */
const inStrictCode = (body: string): string => `(() => { "use strict"; ${body} })();`;

/** A new property of the global object, or the whole of a configurable one. */
const create = (name: string, global: string, held?: HeldBuiltin): string =>
  held
    ? `${held("Object.defineProperty")}(${global}, "${name}", { __proto__: null, value: void 0, writable: true, enumerable: true, configurable: false });`
    : `${global}.${name} = void 0;`;

/** CreateGlobalVarBinding (§9.1.1.4.17). */
const createVar = (name: string, global: string, held?: HeldBuiltin): string =>
  inStrictCode(`if (!${has("hasOwnProperty", global, name)}) ${create(name, global, held)}`);

/**
 * CreateGlobalFunctionBinding (§9.1.1.4.18) without the function's value. A property that `delete` cannot remove takes
 * the function where it is an enumerable one with a value.
 */
const createFunction = (name: string, global: string, held?: HeldBuiltin): string =>
  inStrictCode((held ? "" : removeOwn(name, global)) + create(name, global, held));

function removeOwn(name: string, global: string): string {
  const isAccessor = ["__lookupGetter__", "__lookupSetter__"].map((asked) => has(asked, global, name)).join(" || ");
  const isRefused = `!${has("propertyIsEnumerable", global, name)} || ${isAccessor}`;
  return `try { delete ${global}.${name}; } catch (error) { if (${isRefused}) throw error; } `;
}

/** The TypeError where CanDeclareGlobalVar (§9.1.1.4.15) or CanDeclareGlobalFunction (§9.1.1.4.16) is false. */
function checkDeclarable(name: string, global: string, isFunction: boolean, held: HeldBuiltin): string {
  const refusedByOwn = isFunction ? "!own.configurable && !(own.writable && own.enumerable)" : "false";
  const refused = `own ? ${refusedByOwn} : !${held("Object.isExtensible")}(${global})`;
  return `((own) => { if (${refused}) throw new ${held("TypeError")}("Cannot declare ${name}"); })(${ownDescriptor(name, global, held)});`;
}

/** The descriptor object of the global's own property `name`. */
export const ownDescriptor = (name: string, global: string, held: HeldBuiltin): string =>
  `${held("Object.getOwnPropertyDescriptor")}(${global}, "${name}")`;

const storePastWith = (name: string): string => `${WRITTEN_NAME_PREFIX}store_${name}`;

/** The function of the caller's body that stores into its `name`, which no `with` in the body hides from it. */
export const storeOfBody = (name: string): string =>
  `function ${storePastWith(name)}(${WRITTEN_VALUE}) { ${name} = ${WRITTEN_VALUE}; }`;

const setterOf = (name: string): string => `${WRITTEN_NAME_PREFIX}set_${name}`;

/** The declaration without its name, which the binding it is stored in and `toString` give back. */
function functionExpression(declaration: ts.FunctionDeclaration, { text }: ts.SourceFile): string {
  const { name } = declaration;
  return (
    text.slice(declaration.getStart(), name!.getStart()) + nameMark(name!.text) + text.slice(name!.end, declaration.end)
  );
}

/**
 * A block function whose evaluation also stores into the variable environment (B.3.2.3): a `let` of the block, made
 * before its statements, and the store in place of the declaration.
 */
function blockFunctionEdits(
  { declaration, scope }: AnnexBBlockFunction,
  sourceFile: ts.SourceFile,
): readonly TextEdit[] | undefined {
  const { text } = declaration.name;
  const pos = declaration.getStart(sourceFile);
  const binding = ` let ${text} = ${functionExpression(declaration, sourceFile)}; `;
  const store = `${setterOf(text)}(${text});`;
  if (scope === declaration) return [{ pos, end: declaration.end, text: `{${binding}${store} }` }];
  if (declaration.parent !== scope && !ts.isCaseOrDefaultClause(declaration.parent)) return undefined;
  const stored = { pos, end: declaration.end, text: store };
  if (ts.isBlock(scope)) {
    const open = scope.getStart(sourceFile) + 1;
    return [insertion(open, binding), stored];
  }
  // A `switch` has no place of its own that runs before its clauses, so the binding goes around the statement.
  const statement = scope.parent;
  if (!ts.isSwitchStatement(statement) || namesIt(statement.expression, text)) return undefined;
  const start = statement.getStart(sourceFile);
  return [insertion(start, `{${binding}`), stored, insertion(statement.end, " }")];
}

/** Whether a statement before the text's `declaration` names it. */
function namedBefore({ name, parent, pos }: ts.ClassDeclaration): boolean {
  return (parent as ts.SourceFile).statements.some(
    (statement) => statement.end <= pos && namesIt(statement, name!.text),
  );
}

const namesIt = (node: ts.Node, name: string): boolean =>
  (ts.isIdentifier(node) && node.text === name) || ts.forEachChild(node, (child) => namesIt(child, name)) === true;

/** `var k = 1` in `for (var k = 1 in o)` (B.3.5). */
const startsForIn = ({ parent, declarations: [first] }: ts.VariableDeclarationList): boolean =>
  ts.isForInStatement(parent) && first!.initializer !== undefined;

/**
 * `var a = 1, b` as `a = 1, 0`; the target of a for-in or for-of loop as the name or the pattern alone, whose start
 * value is stored before the object is evaluated.
 */
function storesOf(list: ts.VariableDeclarationList, sourceFile: ts.SourceFile): readonly TextEdit[] {
  const start = list.getStart(sourceFile);
  const [first] = list.declarations;
  if (ts.isForInStatement(list.parent) || ts.isForOfStatement(list.parent)) {
    const target = { pos: start, end: list.end, text: first!.name.getText(sourceFile) };
    const { expression } = list.parent;
    return startsForIn(list)
      ? [
          target,
          insertion(expression.getStart(sourceFile), `(${first!.getText(sourceFile)}, `),
          insertion(expression.end, ")"),
        ]
      : [target];
  }
  // What was a declaration may not go on in the next line, as an expression would.
  const ends = ts.isVariableStatement(list.parent) && !list.parent.getText(sourceFile).endsWith(";");
  return [
    // No statement starts with the brace of a pattern, and its bracket would go on from the line before.
    {
      pos: start,
      end: first!.getStart(sourceFile),
      text: list.declarations.some(({ name }) => !ts.isIdentifier(name)) ? "void 0, " : "",
    },
    ...list.declarations
      .filter(({ initializer }) => !initializer)
      .map((declaration) => ({ pos: declaration.getStart(sourceFile), end: declaration.end, text: "0" })),
    ...(ends ? [insertion(list.end, ";")] : []),
  ];
}
