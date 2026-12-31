// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The file of a program as a run in Node has it: its own text, without what only the compiler reads. The
// compiler's tree of the file is not that of the text: it splits `export function f` in two and gives the parts places
// of their own. So each node is matched with one of a parse of the text, and only such a node gets a probe.
import { basename } from "node:path";
import typescript from "typescript";
import { canWrap } from "../../../tests/helpers/type-claims.ts";
import { VALUE_BRIDGE_PREFIX } from "../../../src/shared/contracts/value-bridge-abi.ts";
import type { ts } from "../../../src/ts-api.ts";
import type { Realm } from "./probes.mts";

/** What the file gives to the realm of a run; the rest is of the engine that runs it. */
export type RunSource = Pick<Realm, "runs" | "sees" | "original" | "textOf" | "placeOf"> & {
  /** The text that runs. Every position is where the file has it. */
  readonly text: string;
  readonly isModule: boolean;
};

type Range = readonly [from: number, to: number];

const { SyntaxKind } = typescript;
/** The import of a library that the compiler links to a program for what it asks its host for, such as `process`. */
const isHostImport = (node: typescript.Node): boolean =>
  typescript.isImportDeclaration(node) &&
  typescript.isStringLiteral(node.moduleSpecifier) &&
  node.moduleSpecifier.text.startsWith(VALUE_BRIDGE_PREFIX);
const isLinked = (node: typescript.Node): boolean =>
  (typescript.isImportDeclaration(node) && !isHostImport(node)) ||
  typescript.isExportDeclaration(node) ||
  typescript.isExportAssignment(node);

/**
 * What only the compiler reads in a file of the benchmarks: type annotations, the `export` of a declaration, and the
 * import of what the host of the run has itself.
 */
function compilerOnly(file: typescript.SourceFile): Range[] {
  const ranges: Range[] = [];
  const visit = (node: typescript.Node): void => {
    if (isHostImport(node)) ranges.push([node.getStart(file), node.end]);
    const { type } = node as { type?: typescript.Node };
    if (type && typescript.isTypeNode(type) && file.text[type.pos - 1] === ":") ranges.push([type.pos - 1, type.end]);
    const modifiers = typescript.canHaveModifiers(node) ? (typescript.getModifiers(node) ?? []) : [];
    for (const modifier of modifiers)
      if (modifier.kind === SyntaxKind.ExportKeyword || modifier.kind === SyntaxKind.DefaultKeyword)
        ranges.push([modifier.getStart(file), modifier.end]);
    typescript.forEachChild(node, visit);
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

const keyOf = ({ kind, pos, end }: Pick<ts.Node, "kind" | "pos" | "end">): string => `${kind}:${pos}:${end}`;

/** The file of the program that is its own: a library that the compiler links stands in for the host. */
export function ownFile(sources: Iterable<ts.SourceFile>): ts.SourceFile | string {
  const own = [...sources].filter((file) => !basename(file.fileName).startsWith(VALUE_BRIDGE_PREFIX));
  return own.length === 1 ? own[0]! : `the program has ${own.length} files of its own`;
}

/** Or why the file cannot run alone. */
export function runSourceOf(file: ts.SourceFile): RunSource | string {
  const parsed = typescript.createSourceFile(file.fileName, file.text, typescript.ScriptTarget.Latest, true);
  if (parsed.statements.some(isLinked)) return "the program imports or exports by a statement of its own";
  const text = blanked(file.text, compilerOnly(parsed));
  const inText = new Map<string, typescript.Node>();
  const note = (node: typescript.Node): void => {
    inText.set(keyOf(node), node);
    typescript.forEachChild(node, note);
  };
  note(parsed);
  // A function that the compiler has made anew keeps the body of the one in the text.
  const original = (node: ts.Node): ts.Node | undefined => {
    const { body } = node as { body?: ts.Node };
    return (inText.get(keyOf(node)) ?? (body && inText.get(keyOf(body))?.parent)) as ts.Node | undefined;
  };
  const startOf = (node: ts.Node): number => (original(node) ?? node).getStart(file);
  return {
    text,
    isModule: typescript.isExternalModule(parsed),
    runs: (node) => node.getSourceFile().fileName === file.fileName,
    sees: (node) => canWrap(node) && inText.has(keyOf(node)),
    original,
    textOf: (node) => text.slice(startOf(node), (original(node) ?? node).end),
    placeOf(node) {
      const { line, character } = file.getLineAndCharacterOfPosition(startOf(node));
      return `${basename(file.fileName)}:${line + 1}:${character}`;
    },
  };
}
