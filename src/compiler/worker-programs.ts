// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10123) `node:worker_threads` in a program: its library (`src/stdlib/worker-threads`), and the texts that its `Worker`s
 * run. Each of those is compiled by itself, by whoever compiles the program, and lies in the module of the program. The
 * trial run finds the texts (`ir/eval/trial/trial-run.ts`). At run time a `Worker` compares its text with them.
 */
import { withCustomSection } from "../emit/wasm-sections.js";
import { tryOut } from "../ir/eval/trial/trial-run.js";
import { Obj, truth } from "../ir/eval/trial/values.js";
import { constantStringValue } from "../shared/literal-string-value.js";
import {
  SHARED_BYTES_SECTION,
  THREAD_PROGRAM_SECTION,
  WORKER_THREADS_GLOBAL,
  WORKER_THREADS_NAMES,
} from "../shared/contracts/thread-host.js";
import { WORKER_THREADS } from "../stdlib/generated/worker-threads-library.js";
import { ts } from "../ts-api.js";
import { librarySupply, type SourceSupply } from "./realm-library-supply.js";
import { sharedBytesModule } from "./shared-bytes-module.js";
import { EXCEPTION_LIBRARY } from "./web-library.js";

const NAMES_MODULE = /\bworker_threads\b/;
const isModuleName = (node: ts.Node | undefined): boolean =>
  node !== undefined && ts.isStringLiteralLike(node) && /^(?:node:)?worker_threads$/.test(node.text);

/** A program that can start others. */
export interface ThreadedSource {
  /** Its files, which read the global object of the library instead of the module. */
  readonly files: Record<string, string>;
  readonly library: SourceSupply;
  /** The texts of the programs it can start, by their number. */
  readonly texts: readonly string[];
  /** The `new Worker` whose text is not known. */
  readonly unknown: readonly { readonly file: string; readonly line: number; readonly column: number }[];
}

/** The program of `files`, if it uses `node:worker_threads`. */
export function threadedSource(files: Record<string, string>): ThreadedSource | undefined {
  const using = Object.entries(files).filter(([, text]) => NAMES_MODULE.test(text));
  if (using.length === 0) return undefined;
  const changed = using.map(([file, text]) => [file, withGlobal(sourceOf(file, text))] as const);
  const found = changed.map(([file, text]) => workerTexts(sourceOf(file, text)));
  const texts = [...new Set(found.flatMap(({ texts }) => texts))];
  return {
    files: { ...files, ...Object.fromEntries(changed) },
    library: libraryFor(texts),
    texts,
    unknown: found.flatMap(({ unknown }) => unknown),
  };
}

const sourceOf = (file: string, text: string): ts.SourceFile =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

const libraryFor = (texts: readonly string[]): SourceSupply =>
  librarySupply(
    "worker-threads",
    `const WORKER_PROGRAMS = ${JSON.stringify(texts)};\n${WORKER_THREADS}`,
    [WORKER_THREADS_GLOBAL],
    { uses: [EXCEPTION_LIBRARY] },
  );

/** The text of `source` with the global in place of each import and `require` of the module. Its lines stay. */
function withGlobal(source: ts.SourceFile): string {
  const edits: { readonly node: ts.Node; readonly text: string }[] = [];
  let hadImport = false;
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && isModuleName(node.moduleSpecifier)) {
      const text = bindingsOf(node.importClause);
      if (text === undefined) return;
      hadImport = true;
      edits.push({ node, text });
    } else if (isRequire(node)) edits.push({ node, text: WORKER_THREADS_GLOBAL });
    else ts.forEachChild(node, visit);
  };
  visit(source);
  let text = source.text;
  for (const { node, text: replacement } of edits.reverse()) {
    const lines = "\n".repeat(node.getText().split("\n").length - 1);
    text = text.slice(0, node.getStart()) + replacement + lines + text.slice(node.end);
  }
  return hadImport ? `${text}\nexport {};` : text;
}

const isRequire = (node: ts.Node): boolean =>
  ts.isCallExpression(node) &&
  ts.isIdentifier(node.expression) &&
  node.expression.text === "require" &&
  isModuleName(node.arguments[0]);

/** Declarations of what `clause` imports; undefined where it names something that the library lacks. */
function bindingsOf(clause: ts.ImportClause | undefined): string | undefined {
  if (!clause) return "";
  if (clause.isTypeOnly) return undefined;
  const { name, namedBindings } = clause;
  const wholes = [name, namedBindings && ts.isNamespaceImport(namedBindings) ? namedBindings.name : undefined];
  const parts = namedBindings && ts.isNamedImports(namedBindings) ? namedBindings.elements : [];
  const imported = parts.map((part) => [(part.propertyName ?? part.name).text, part.name.text] as const);
  if (!imported.every(([from]) => WORKER_THREADS_NAMES.includes(from))) return undefined;
  const members = imported.map(([from, to]) => (from === to ? to : `${from}: ${to}`));
  return [...wholes.flatMap((whole) => whole?.text ?? []), ...(members.length ? [`{ ${members.join(", ")} }`] : [])]
    .map((binding) => `const ${binding} = ${WORKER_THREADS_GLOBAL};`)
    .join(" ");
}

function workerTexts(source: ts.SourceFile): Pick<ThreadedSource, "texts" | "unknown"> {
  const texts = new Set<string>();
  const unknown = new Set<ts.Node>();
  tryOut(source, (site, { path }, [text, options]) => {
    if (path !== `${WORKER_THREADS_GLOBAL}.Worker`) return;
    const isText = options instanceof Obj && truth(options.members.get("eval")) === true;
    if (isText && typeof text === "string") texts.add(text);
    else unknown.add(site);
  });
  // The run may end before it comes to all of them.
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!ts.isNewExpression(node) || !node.arguments?.[1]) return;
    const text = constantStringValue(node.arguments[0]!);
    if (text !== undefined && isForText(node.arguments[1])) texts.add(text);
  };
  visit(source);
  const places = [...unknown].map((site) => {
    const { line, character } = source.getLineAndCharacterOfPosition(site.getStart());
    return { file: source.fileName, line: line + 1, column: character + 1 };
  });
  return { texts: [...texts], unknown: places };
}

/** `{ eval: true }`, among other options. */
const isForText = (options: ts.Expression): boolean =>
  ts.isObjectLiteralExpression(options) &&
  options.properties.some(
    (property) =>
      ts.isPropertyAssignment(property) &&
      ts.isIdentifier(property.name) &&
      property.name.text === "eval" &&
      property.initializer.kind === ts.SyntaxKind.TrueKeyword,
  );

/** The module of a program with those that it can start. */
export function withPrograms(binary: Uint8Array, programs: readonly Uint8Array[]): Uint8Array {
  const shared = withCustomSection(binary, SHARED_BYTES_SECTION, sharedBytesModule());
  return programs.reduce((module, program) => withCustomSection(module, THREAD_PROGRAM_SECTION, program), shared);
}
