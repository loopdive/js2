// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { CompileOptions } from "../index.js";
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import { preparedEntrySourceGoal } from "../compiler/prepared-code-strictness.js";
import { realmOwnsGlobal } from "../ir/program/builtin-prototype-keys.js";
import { isBindingSiteName, isNonReferenceName, occurrenceIsWriteTarget } from "../shared/binding-writes.js";
import { blankPreservingLines } from "../shared/blank-source.js";
import type { CompileTargetProfile } from "../target-profile.js";
import { ts } from "../ts-api.js";

/**
 * (#7672) `files` without the script-level `var X;` of a global `X` the standalone realm holds. Such a declarator
 * declares nothing: CreateGlobalVarBinding (§9.1.1.4.17) creates no property where the global object has one, and a
 * declarator without an initializer stores nothing when it runs. Left in, it would give the name a home of its own
 * that starts at `undefined`, and the checker would call the name the program's. A name code assigns keeps it: that
 * home is where the new value lives. `sources` are parses of `files` or of same-length rewrites of them; blanking
 * keeps every position. Returns `files` itself when nothing is blanked.
 */
export function blankValuelessGlobalVars(
  files: Record<string, string>,
  sources: readonly ts.SourceFile[],
  profile: CompileTargetProfile,
  options: CompileOptions,
): Record<string, string> {
  if (profile.backend !== "wasmgc" || profile.target !== "standalone" || preparedEntrySourceGoal(options) === "module")
    return files;
  const scripts = new Map(
    sources
      .filter((source) => !source.isDeclarationFile && !ts.isExternalModule(source))
      .map((source) => [normalizeMultiFileName(source.fileName), globalVarLists(source)]),
  );
  if (![...scripts.values()].some((lists) => lists.length > 0)) return files;
  const needHome = new Set(sources.flatMap(namesNeedingHome));
  const texts = Object.entries(files).map(([file, text]) => {
    const lists = scripts.get(normalizeMultiFileName(file)) ?? [];
    return [file, lists.reduce((result, list) => blankDeclarators(result, list, needHome), text)] as const;
  });
  return texts.every(([file, text]) => text === files[file]) ? files : Object.fromEntries(texts);
}

const isVarList = (node: ts.Node): node is ts.VariableDeclarationList =>
  ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.BlockScoped) === 0;

/** `declaration` is the `X` of a `var X;` that repeats a global. A `var eval` is an early error in strict code. */
const repeatsGlobal = ({ name, initializer, type }: ts.VariableDeclaration): boolean =>
  ts.isIdentifier(name) && !initializer && !type && name.text !== "eval" && realmOwnsGlobal(name.text);

/** The `var` lists of `source`'s global scope, in source order, that repeat a global. */
function globalVarLists(source: ts.SourceFile): ts.VariableDeclarationList[] {
  const lists: ts.VariableDeclarationList[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassStaticBlockDeclaration(node) || ts.isModuleDeclaration(node)) return;
    if (!isVarList(node)) ts.forEachChild(node, visit);
    else if (!ts.isForInStatement(node.parent) && !ts.isForOfStatement(node.parent))
      if (node.declarations.some(repeatsGlobal)) lists.push(node);
  };
  visit(source);
  return lists;
}

/**
 * The names whose `var` is more than a repetition of the global: those code assigns, and those another kind of
 * declaration binds outside a function (beside a lexical one the `var` is an early error).
 */
function namesNeedingHome(source: ts.SourceFile): string[] {
  const names: string[] = [];
  const visit = (node: ts.Node, inFunction: boolean): void => {
    if (ts.isIdentifier(node)) {
      const bound = isBindingSiteName(node) && !(ts.isVariableDeclaration(node.parent) && isVarList(node.parent.parent));
      if (bound ? !inFunction : !isNonReferenceName(node) && occurrenceIsWriteTarget(node, false)) names.push(node.text);
    }
    // A function declaration's own name is bound outside it.
    const inner = inFunction || ts.isFunctionLike(node);
    ts.forEachChild(node, (child) => visit(child, ts.isFunctionDeclaration(node) && child === node.name ? inFunction : inner));
  };
  visit(source, false);
  return names;
}

/** `text` with the declarators of `list` that repeat a global blanked, and the whole statement where none is left. */
function blankDeclarators(text: string, list: ts.VariableDeclarationList, needHome: ReadonlySet<string>): string {
  const { declarations, parent } = list;
  const isKept = (declaration: ts.VariableDeclaration): boolean =>
    !repeatsGlobal(declaration) || needHome.has((declaration.name as ts.Identifier).text);
  const blank = (result: string, start: number, end: number, first = ""): string =>
    result.slice(0, start) + first + blankPreservingLines(result.slice(start + first.length, end)) + result.slice(end);
  const lastKept = declarations.map(isKept).lastIndexOf(true);
  const inner = declarations.reduce(
    (result, declaration, index) =>
      index > lastKept || isKept(declaration)
        ? result
        : blank(result, declaration.getStart(), declarations[index + 1]!.getStart()),
    text,
  );
  if (lastKept === declarations.length - 1) return inner;
  const tail = lastKept < 0 ? list.getStart() : declarations[lastKept]!.end;
  // The `;` ends the statement where the source left that to the line end.
  return ts.isVariableStatement(parent) ? blank(inner, tail, parent.end, ";") : blank(inner, tail, list.end);
}
