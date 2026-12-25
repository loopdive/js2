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
import type { NamePlaces } from "./eval-name-places.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

export interface DeclarationEdits {
  /** What runs before the text's first statement: the instantiation of its declarations (§19.2.1.3). */
  readonly hoisted: readonly string[];
  readonly edits: readonly TextEdit[];
}

/**
 * Undefined where a declaration has no such store: a pattern, or a list that mixes both kinds of name. `receiver` is
 * the global object at the call. The global properties of an eval's text are deletable, those of a Script are not.
 */
export function declarationEdits(
  script: ParsedEvalScript,
  places: NamePlaces,
  receiver: "this" | "globalThis",
  deletable: boolean,
): DeclarationEdits | undefined {
  const { sourceFile } = script;
  const functions = new Map<string, string>();
  const edits: TextEdit[] = [];
  const visit = (node: ts.Node): boolean => {
    if (ts.isFunctionDeclaration(node) && ts.isSourceFile(node.parent)) {
      const { text } = node.name!;
      // A nested function declaration that code stores into has no lowering, unlike a `var`.
      if (!places.has(text) && !isStoredInto(sourceFile, text)) return true;
      functions.delete(text);
      const value = functionExpression(node, sourceFile);
      const isHidden = places.get(text) === "hidden";
      functions.set(
        text,
        isHidden
          ? `${receiver}.${text} = ({ ${text}: ${value} }).${text};`
          : `${places.has(text) ? "" : "var "}${text} = ${value};`,
      );
      edits.push({ pos: node.getStart(sourceFile), end: node.end, text: ";" });
      return true;
    }
    // A class binding read in its TDZ is modelled for a `let` alone.
    if (ts.isClassDeclaration(node) && ts.isSourceFile(node.parent) && namedBefore(node))
      edits.push(insertion(node.getStart(sourceFile), `let ${node.name!.text} = `), insertion(node.end, ";"));
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return true;
    if (ts.isVariableDeclarationList(node) && isVarDeclarationList(node)) {
      const stored = node.declarations.filter(({ name }) => !ts.isIdentifier(name) || places.has(name.text));
      if (stored.some(({ name }) => !ts.isIdentifier(name))) return false;
      // `for (var k = 1 in o)` (B.3.5) has no form without its `var`.
      if (stored.length > 0 && ts.isForInStatement(node.parent) && node.declarations[0]!.initializer) return false;
      if (stored.length > 0 && stored.length < node.declarations.length) return false;
      if (stored.length > 0) edits.push(...storesOf(node, sourceFile));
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
    setters.push(`let ${setterOf(text)} = (value) => { ${text} = value; };`);
  }
  const created = [...places].flatMap(([name, place]) =>
    place === "global" || place === "hidden" ? createGlobal(name, receiver, functions.has(name), deletable) : [],
  );
  return { hoisted: [...created, ...functions.values(), ...new Set(setters)], edits };
}

/**
 * CreateGlobalVarBinding (§9.1.1.4.17) or CreateGlobalFunctionBinding (§9.1.1.4.18) without the function's value. Strict
 * code throws the TypeError of a global object that takes no property, or keeps one that is no writable data property.
 */
function createGlobal(name: string, global: string, isFunction: boolean, deletable: boolean): string {
  const has = (test: string) => `({}).${test}.call(${global}, "${name}")`;
  const descriptor = "{ value: void 0, writable: true, enumerable: true, configurable: false }";
  const create = deletable
    ? `${global}.${name} = void 0;`
    : `({}).constructor.defineProperty(${global}, "${name}", ${descriptor});`;
  const body = isFunction
    ? `try { delete ${global}.${name}; } catch (error) { if (!${has("propertyIsEnumerable")}) throw error; } ${create}`
    : `if (!${has("hasOwnProperty")}) ${create}`;
  return `(() => { "use strict"; ${body} })();`;
}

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

/** `var a = 1, b` as `a = 1, 0`; the target of a for-in or for-of loop as the name alone. */
function storesOf(list: ts.VariableDeclarationList, sourceFile: ts.SourceFile): readonly TextEdit[] {
  const start = list.getStart(sourceFile);
  const [first] = list.declarations;
  if (ts.isForInStatement(list.parent) || ts.isForOfStatement(list.parent))
    return [{ pos: start, end: list.end, text: first!.name.getText(sourceFile) }];
  // What was a declaration may not go on in the next line, as an expression would.
  const ends = ts.isVariableStatement(list.parent) && !list.parent.getText(sourceFile).endsWith(";");
  return [
    { pos: start, end: first!.getStart(sourceFile), text: "" },
    ...list.declarations
      .filter(({ initializer }) => !initializer)
      .map((declaration) => ({ pos: declaration.getStart(sourceFile), end: declaration.end, text: "0" })),
    ...(ends ? [insertion(list.end, ";")] : []),
  ];
}
