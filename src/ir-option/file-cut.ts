// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10208) Where a large module is cut into pieces that run one after the other. The code that runs at once keeps its
// order. A function declaration can be called before its place in the text, so it goes to the first piece whose code
// that runs at once names it, directly or through other functions: no piece names a function of a later one.

import { listUnder } from "../shared/contracts/list-under.js";
import { bindingScope } from "../ir/analysis/ast-scope.js";
import { writtenLater } from "../ir/analysis/later-writes.js";
import {
  hasDynamicScope,
  identifierWritesOf,
  isBindingSiteName,
  isDeclaredLocalName,
  isNonReferenceName,
} from "../shared/binding-writes.js";
import { hasModifier } from "../resolve/module-specifiers.js";
import { isVarDeclarationList } from "../shared/var-declaration-lists.js";
import { ts } from "../ts-api.js";

/** What a piece has of the text, about: each costs a compile of its own, so a file of fewer than three stays whole. */
const PIECE_SIZE = 125_000;

/** A place that names what the module declares or imports, outside its declarations. */
export interface NameUse {
  readonly at: ts.Identifier;
  /** The place of its statement among those of the module. */
  readonly statement: number;
  readonly isWrite: boolean;
}

export interface ModuleName {
  readonly kind: "import" | "function" | "var" | "lexical";
  /** The first statement that declares it, and the last one: a `var` can have several. */
  readonly declared: number;
  declaredLast: number;
  /** Whether a declaration has `export` before it. */
  isExported: boolean;
  readonly uses: NameUse[];
}

export interface FileCut {
  readonly names: ReadonlyMap<string, ModuleName>;
  /** The piece that has each statement; those that name another module are in the last one. */
  readonly pieceOf: readonly number[];
  readonly last: number;
  /** Whether the name can get another value once the piece that declares it has run. */
  changesLater(name: string): boolean;
}

/** `import … from` and `export … from`. */
export const requestsModule = (statement: ts.Statement): statement is ts.ImportDeclaration | ts.ExportDeclaration =>
  (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier !== undefined;

const isDefaultExport = (statement: ts.Statement): boolean =>
  ts.isExportAssignment(statement) || hasModifier(statement, ts.SyntaxKind.DefaultKeyword);

/** Whether an identifier that declares nothing is only a word: the key of a pattern, or what an export is called. */
function isOnlyWord(word: ts.Identifier): boolean {
  const { parent } = word;
  if (ts.isBindingElement(parent)) return parent.propertyName === word;
  if (ts.isExportSpecifier(parent)) return parent.propertyName !== undefined && parent.propertyName !== word;
  return ts.isMetaProperty(parent) || isNonReferenceName(word);
}

function kindOf(name: ts.Identifier): ModuleName["kind"] {
  if (!isDeclaredLocalName(name)) return "import";
  if (ts.isFunctionDeclaration(name.parent)) return "function";
  const list = ts.findAncestor(name, ts.isVariableDeclarationList);
  return list && !ts.isClassDeclaration(name.parent) && isVarDeclarationList(list) ? "var" : "lexical";
}

/** `using` of the module itself, which ends with the module. */
const endsWithModule = (node: ts.Node): boolean =>
  ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.Using) !== 0 && ts.isSourceFile(node.parent.parent);

/** What makes the names of a module more than its text shows, or a statement's place matter. */
const isBeyondText = (node: ts.Node): boolean =>
  ts.isDecorator(node) ||
  (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) ||
  endsWithModule(node);

/** The names of the module's own scope, or nothing where its text does not show all that uses them. */
function namesOf(module: ts.SourceFile): Map<string, ModuleName> | undefined {
  const names = new Map<string, ModuleName>();
  const uses: (readonly [string, NameUse])[] = [];
  const written = new Set<ts.Identifier>();
  const declare = (name: ts.Identifier, statement: number): void => {
    const isExported = hasModifier(module.statements[statement]!, ts.SyntaxKind.ExportKeyword);
    const known = names.get(name.text);
    if (known) {
      known.declaredLast = statement;
      known.isExported ||= isExported;
    } else
      names.set(name.text, { kind: kindOf(name), declared: statement, declaredLast: statement, isExported, uses: [] });
  };
  const visit = (node: ts.Node, statement: number): boolean => {
    if (isBeyondText(node)) return false;
    for (const { target } of identifierWritesOf(node)) written.add(target);
    if (ts.isIdentifier(node)) {
      if (isBindingSiteName(node)) {
        if (bindingScope(node) === module) declare(node, statement);
      } else if (!requestsModule(module.statements[statement]!) && !isOnlyWord(node) && bindingScope(node) === module)
        uses.push([node.text, { at: node, statement, isWrite: written.has(node) }]);
    }
    return !ts.forEachChild(node, (child) => !visit(child, statement));
  };
  if (hasDynamicScope(module) || !module.statements.every(visit)) return undefined;
  for (const [name, use] of uses) {
    const used = names.get(name);
    if (!used) return undefined;
    used.uses.push(use);
  }
  return names;
}

/** Of `functions`, the statement of `starts` that is the first to name each, directly or through others. */
function broughtBy(starts: readonly number[], functions: readonly ModuleName[]): ReadonlyMap<number, number> {
  const named = new Map<number, number[]>();
  for (const { declared, uses } of functions) for (const { statement } of uses) listUnder(named, statement, declared);
  const found = new Map<number, number>();
  for (const start of starts) {
    const waiting = [start];
    for (let from = waiting.pop(); from !== undefined; from = waiting.pop())
      for (const called of named.get(from) ?? []) {
        if (found.has(called)) continue;
        found.set(called, start);
        waiting.push(called);
      }
  }
  return found;
}

/** The statements that run at once, in their order. What a module exports is there for others after all of them. */
function startsOf({ statements }: ts.SourceFile): number[] {
  const isExport = (place: number): boolean => ts.isExportDeclaration(statements[place]!);
  const starts = [...statements.keys()].filter((place) => !ts.isFunctionDeclaration(statements[place]!));
  return [...starts.filter((place) => !isExport(place)), ...starts.filter(isExport)];
}

/** The statements with one before them that declares the same name. */
function continued(names: Iterable<ModuleName>): ReadonlySet<number> {
  const found = new Set<number>();
  for (const { declared, declaredLast } of names)
    for (let place = declared + 1; place <= declaredLast; place++) found.add(place);
  return found;
}

/** The piece of each statement of `module`. */
function placement(module: ts.SourceFile, names: Iterable<ModuleName>, pieceSize: number): readonly number[] {
  const { statements } = module;
  const all = [...names];
  const starts = startsOf(module);
  const bringer = broughtBy(
    starts,
    all.filter(({ kind }) => kind === "function"),
  );
  // What nothing names can be anywhere.
  const startOf = (place: number): number =>
    ts.isFunctionDeclaration(statements[place]!) ? (bringer.get(place) ?? starts.at(-1)!) : place;
  const sizes = new Map<number, number>();
  for (const [place, { pos, end }] of statements.entries()) {
    const start = startOf(place);
    sizes.set(start, (sizes.get(start) ?? 0) + end - pos);
  }

  const total = module.text.length;
  const target = total / Math.round(total / pieceSize);
  const isContinued = continued(all);
  const pieces = new Map<number, number>();
  let piece = 0;
  let begun = 0;
  let size = 0;
  let hasDefault = false;
  for (const start of starts) {
    const own = sizes.get(start)!;
    // A little beside something large that stays in one piece is not worth a compile.
    const isWorth = Math.min(size - begun, total - size) > pieceSize / 2;
    if (isWorth && size + own / 2 > (piece + 1) * target && !hasDefault && !isContinued.has(start)) {
      piece++;
      begun = size;
    }
    pieces.set(start, piece);
    size += own;
    // The last piece exports it.
    hasDefault ||= isDefaultExport(statements[start]!);
  }
  return statements.map((statement, place) => (requestsModule(statement) ? piece : (pieces.get(startOf(place)) ?? 0)));
}

/** The pieces of `module`, or nothing where it is small or they would not do what it does. */
export function cutOf(module: ts.SourceFile, pieceSize = PIECE_SIZE): FileCut | undefined {
  if (module.text.length < 3 * pieceSize || !ts.isExternalModule(module)) return undefined;
  const names = namesOf(module);
  if (!names || names.has("__proto__")) return undefined;
  const pieceOf = placement(module, names.values(), pieceSize);
  const last = Math.max(...pieceOf);
  const isMisplaced = (statement: ts.Statement, place: number): boolean =>
    pieceOf[place] !== last && isDefaultExport(statement);
  if (last === 0 || module.statements.some(isMisplaced)) return undefined;
  const isWrittenLater = writtenLater(module);
  return {
    names,
    pieceOf,
    last,
    changesLater(name) {
      const { declared, uses } = names.get(name)!;
      const isElsewhere = ({ isWrite, statement }: NameUse) => isWrite && pieceOf[statement] !== pieceOf[declared];
      return isWrittenLater(name) || uses.some(isElsewhere);
    },
  };
}
