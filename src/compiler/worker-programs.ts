// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10123) `node:worker_threads` in a program: its library (`src/stdlib/worker-threads`), and the texts that its `Worker`s
 * run. Each of those is compiled by itself, by whoever compiles the program, and lies in the module of the program. The
 * trial run finds the texts (`ir/eval/trial/trial-run.ts`). At run time a `Worker` compares its text with them.
 */
import { withCustomSection } from "../emit/wasm-sections.js";
import { tryOut } from "../ir/eval/trial/trial-run.js";
import { Obj, truth } from "../ir/eval/trial/values.js";
import { importPhase, isImportExpression } from "../shared/import-calls.js";
import { constantStringValue } from "../shared/literal-string-value.js";
import { LOADER_EXPORT } from "../shared/contracts/cjs-loader-abi.js";
import {
  COMMAND_WORKER_THREADS,
  isWorkerThreadsModule,
  SHARED_BYTES_SECTION,
  THREAD_PLACES,
  THREAD_PROGRAM_SECTION,
  THREAD_QUESTION,
  THREAD_RECORD_SIZE,
  THREADLESS_WORKER_THREADS,
  WORKER_THREADS_GLOBAL,
  type WorkerThreadsModule,
} from "../shared/contracts/thread-host.js";
import { WORKER_THREADS } from "../stdlib/generated/worker-threads-library.js";
import { ts } from "../ts-api.js";
import { librarySupply, type SourceSupply } from "./realm-library-supply.js";
import { sharedBytesModule } from "../native/shared-bytes-module.js";
import { EXCEPTION_LIBRARY } from "./web-library.js";

const NAMES_MODULE = new RegExp(`\\bworker_threads\\b|\\b${WORKER_THREADS_GLOBAL}\\b`);
const isModuleName = (node: ts.Node | undefined): boolean =>
  node !== undefined && ts.isStringLiteralLike(node) && isWorkerThreadsModule(node.text);

/** Where a program starts another that nobody knows. */
export interface UnknownWorker {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

interface ThreadedSource {
  /** Its files, which read the global object of the library instead of the module. */
  readonly files: Record<string, string>;
  /** The texts of the programs it may start. */
  readonly texts: readonly string[];
  readonly unknown: readonly UnknownWorker[];
}

/** A program that can start others. */
export interface ThreadedProgram<Program> {
  readonly files: Record<string, string>;
  readonly library: SourceSupply;
  /** Those that it can start, by their number. */
  readonly programs: readonly Program[];
  readonly unknown: readonly UnknownWorker[];
}

/** Builds the program of a text, or says why there is none. `within`: the texts of the programs that start it, and its own. */
export type BuildWorker<Program> = (
  text: string,
  within: readonly string[],
) => Promise<Program | { readonly failure: string }>;

/** The program of `files` with those that it starts, if it uses `node:worker_threads`. */
export async function threadedProgram<Program extends object>(
  files: Record<string, string>,
  within: readonly string[],
  build: BuildWorker<Program>,
): Promise<ThreadedProgram<Program> | undefined> {
  const source = threadedSource(files);
  if (!source) return undefined;
  const texts: string[] = [];
  const programs: Program[] = [];
  const failures: [text: string, reason: string][] = [];
  for (const text of source.texts) {
    const program = within.includes(text)
      ? { failure: "js2 does not support a Worker that starts its own program again" }
      : await build(text, [...within, text]);
    if ("failure" in program) failures.push([text, program.failure]);
    else {
      texts.push(text);
      programs.push(program);
    }
  }
  return { files: source.files, library: libraryFor(texts, failures), programs, unknown: source.unknown };
}

/** The program of `files`, if it uses `node:worker_threads`. */
export function threadedSource(files: Record<string, string>): ThreadedSource | undefined {
  const using = Object.entries(files).filter(([, text]) => NAMES_MODULE.test(text));
  const changed = using
    .map(([file, text]) => [file, withGlobal(sourceOf(file, text), COMMAND_WORKER_THREADS)] as const)
    .filter(([, text]) => text.includes(WORKER_THREADS_GLOBAL));
  if (changed.length === 0) return undefined;
  const found = changed.map(([file, text]) => workerTexts(sourceOf(file, text)));
  return {
    files: { ...files, ...Object.fromEntries(changed) },
    texts: [...new Set(found.flatMap(({ texts }) => texts))],
    unknown: found.flatMap(({ unknown }) => unknown),
  };
}

/** (#10925) `files` of a program without threads, which finds the module as a global of the web library. */
export const withThreadlessModule = (files: Record<string, string>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(files).map(([file, text]) => [
      file,
      NAMES_MODULE.test(text) ? withGlobal(sourceOf(file, text), THREADLESS_WORKER_THREADS) : text,
    ]),
  );

const sourceOf = (file: string, text: string): ts.SourceFile =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

/** The library behind what it has to know: the programs, and the numbers of the contract with the host. */
function libraryFor(texts: readonly string[], failures: readonly (readonly [string, string])[]): SourceSupply {
  const facts = {
    WORKER_PROGRAMS: texts,
    WORKER_FAILURES: failures,
    THREAD_QUESTION,
    THREAD_PLACES,
    THREAD_RECORD_SIZE,
  };
  const lines = Object.entries(facts).map(([name, value]) => `const ${name} = ${JSON.stringify(value)};`);
  return librarySupply("worker-threads", [...lines, WORKER_THREADS].join("\n"), [WORKER_THREADS_GLOBAL], {
    uses: [EXCEPTION_LIBRARY],
  });
}

/** The text of `source` with the global of `module` in place of each import, `import()` and `require` of it. Its lines stay. */
function withGlobal(source: ts.SourceFile, module: WorkerThreadsModule): string {
  const edits: { readonly node: ts.Node; readonly text: string }[] = [];
  let hadImport = false;
  const visit = (node: ts.Node, hasRequire: boolean): void => {
    if (ts.isImportDeclaration(node) && isModuleName(node.moduleSpecifier)) {
      const text = bindingsOf(node.importClause, module);
      if (text === undefined) return;
      hadImport = true;
      edits.push({ node, text });
    } else if (hasRequire && isRequire(node)) edits.push({ node, text: module.global });
    else if (isImportExpression(node) && importPhase(node) === "evaluation" && isModuleName(node.arguments[0]))
      edits.push({ node, text: promiseOf(module.global) });
    else {
      // A local require shadows calls, never imports of the worker library.
      const isShadowed = declaresRequire(node);
      ts.forEachChild(node, (child) => visit(child, hasRequire && !isShadowed));
    }
  };
  visit(source, true);
  let text = source.text;
  for (const { node, text: replacement } of edits.reverse()) {
    const lines = "\n".repeat(node.getText().split("\n").length - 1);
    text = text.slice(0, node.getStart()) + replacement + lines + text.slice(node.end);
  }
  return hadImport ? `${text}\nexport {};` : text;
}

/** What an `import()` of the module becomes. It starts with a name: a parenthesis would call what a line before ends with. */
const promiseOf = (global: string): string => `globalThis.Promise.resolve({ ...${global}, default: ${global} })`;

/** Whether `require` is something else in `node`. */
function declaresRequire(node: ts.Node): boolean {
  if (ts.isFunctionLike(node))
    return node.parameters.some(({ name }) => ts.isIdentifier(name) && name.text === "require");
  const statements = ts.isSourceFile(node) || ts.isBlock(node) ? node.statements : [];
  return statements.some((statement) =>
    ts.isVariableStatement(statement)
      ? statement.declarationList.declarations.some(({ name }) => ts.isIdentifier(name) && name.text === "require")
      : ts.isFunctionDeclaration(statement) && statement.name?.text === "require",
  );
}

const isRequire = (node: ts.Node): boolean =>
  ts.isCallExpression(node) &&
  ts.isIdentifier(node.expression) &&
  node.expression.text === "require" &&
  isModuleName(node.arguments[0]);

/** Declarations of what `clause` imports; undefined where it names something that the library lacks. */
function bindingsOf(clause: ts.ImportClause | undefined, { global, names }: WorkerThreadsModule): string | undefined {
  if (!clause) return "";
  if (clause.isTypeOnly) return undefined;
  const { name, namedBindings } = clause;
  const wholes = [name, namedBindings && ts.isNamespaceImport(namedBindings) ? namedBindings.name : undefined];
  const parts = namedBindings && ts.isNamedImports(namedBindings) ? namedBindings.elements : [];
  const bind = (binding: string) => `const ${binding} = ${global};`;
  const declarations = wholes.flatMap((whole) => (whole ? [bind(whole.text)] : []));
  const members: string[] = [];
  for (const part of parts) {
    if (part.isTypeOnly) continue;
    const from = (part.propertyName ?? part.name).text;
    const to = part.name.text;
    // The CommonJS linker can append the import after its first call. A function declaration is hoisted.
    if (from === LOADER_EXPORT) declarations.push(`function ${to}() { return ${global}; }`);
    else if (names.includes(from)) members.push(from === to ? to : `${from}: ${to}`);
    else return undefined;
  }
  if (members.length) declarations.push(bind(`{ ${members.join(", ")} }`));
  return declarations.join(" ");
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
  const isWorker = workerNames(source);
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!ts.isNewExpression(node) || !node.arguments?.[1] || !isWorker(node.expression)) return;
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

/** Whether an expression is the class `Worker` of the library, as far as its name tells. */
function workerNames(source: ts.SourceFile): (callee: ts.Expression) => boolean {
  const names = new Set<string>();
  const modules = [WORKER_THREADS_GLOBAL, `await ${promiseOf(WORKER_THREADS_GLOBAL)}`];
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!ts.isBindingElement(node) || !ts.isIdentifier(node.name)) return;
    const { initializer } = node.parent.parent as ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement;
    const member = node.propertyName ?? node.name;
    if (initializer && modules.includes(initializer.getText()) && ts.isIdentifier(member) && member.text === "Worker")
      names.add(node.name.text);
  };
  visit(source);
  return (callee) =>
    ts.isPropertyAccessExpression(callee) ? callee.name.text === "Worker" : names.has(callee.getText());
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
