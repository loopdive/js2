// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The file of a program as a run in Node has it: its own text, without what only the compiler reads. The
// compiler's tree of the file is not that of the text: it splits `export function f` in two and gives the parts places
// of their own. So each node is matched with one of a parse of the text, and only such a node gets a probe.
import { isValueBridgeFile } from "../../../src/shared/contracts/value-bridge-abi.ts";
import { ts } from "../../../src/ts-api.ts";
import { erasedTypes } from "../erased-types.mts";
import { canWrap } from "../wrapped-source.mts";
import type { Realm } from "./probes.mts";

/** What the file gives to the realm of a run; the rest is of the engine that runs it. */
export type RunSource = Pick<Realm, "runs" | "sees" | "original" | "textOf"> & {
  /** The text that runs. Every position is where the file has it. */
  readonly text: string;
  readonly isModule: boolean;
};

type Range = readonly [from: number, to: number];

/** The import of a file that the compiler joins to a program for what it asks its host for, such as `process`. */
const isHostImport = (node: ts.Node): boolean =>
  ts.isImportDeclaration(node) &&
  ts.isStringLiteral(node.moduleSpecifier) &&
  isValueBridgeFile(node.moduleSpecifier.text);
const isLinked = (node: ts.Node): boolean =>
  (ts.isImportDeclaration(node) && !isHostImport(node)) || ts.isExportDeclaration(node) || ts.isExportAssignment(node);

/** What makes a file of the benchmarks a module: the `export` of a declaration, and the import of what the host has itself. */
function moduleOnly(file: ts.SourceFile): Range[] {
  const ranges: Range[] = [];
  const visit = (node: ts.Node): void => {
    if (isHostImport(node)) ranges.push([node.getStart(file), node.end]);
    const modifiers = ts.canHaveModifiers(node) ? (ts.getModifiers(node) ?? []) : [];
    for (const modifier of modifiers)
      if (modifier.kind === ts.SyntaxKind.ExportKeyword || modifier.kind === ts.SyntaxKind.DefaultKeyword)
        ranges.push([modifier.getStart(file), modifier.end]);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return ranges;
}

/** The text with spaces over each range, so that every position stays where the file has it. */
const blanked = (text: string, ranges: readonly Range[]): string =>
  ranges.reduce(
    (out, [from, to]) => out.slice(0, from) + out.slice(from, to).replace(/\S/g, " ") + out.slice(to),
    text,
  );

/** The text as a script of JavaScript; undefined where it is none without its types. */
function scriptText(parsed: ts.SourceFile): string | undefined {
  try {
    return blanked(erasedTypes(parsed.fileName, parsed.text), moduleOnly(parsed));
  } catch {
    return undefined;
  }
}

/** Both trees are of one parser, so a kind is the same number in them. */
const keyOf = ({ kind, pos, end }: Pick<ts.Node, "kind" | "pos" | "end">): string => `${kind}:${pos}:${end}`;

/** Or why the file cannot run alone. */
export function runSourceOf(file: ts.SourceFile): RunSource | string {
  const parsed = ts.createSourceFile(file.fileName, file.text, ts.ScriptTarget.Latest, true);
  if (parsed.statements.some(isLinked)) return "the program imports or exports by a statement of its own";
  const text = scriptText(parsed);
  if (text === undefined) return "the program is no JavaScript without its types";
  const inText = new Map<string, ts.Node>();
  const note = (node: ts.Node): void => {
    inText.set(keyOf(node), node);
    ts.forEachChild(node, note);
  };
  note(parsed);
  // A function that the compiler has made anew keeps the body of the one in the text.
  const original = (node: ts.Node): ts.Node | undefined => {
    const { body } = node as { body?: ts.Node };
    return inText.get(keyOf(node)) ?? (body && inText.get(keyOf(body))?.parent);
  };
  return {
    text,
    isModule: ts.isExternalModule(parsed),
    runs: (node) => node.getSourceFile().fileName === file.fileName,
    sees: (node) => canWrap(node) && inText.has(keyOf(node)),
    original,
    textOf(node) {
      const real = original(node) ?? node;
      return text.slice(real.getStart(file), real.end);
    },
  };
}
