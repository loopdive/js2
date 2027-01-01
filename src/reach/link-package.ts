// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9859) The files of one package as modules that an analysis can follow a value through. A CommonJS file gets its code
 * put in a function, on the line it was on, and `require` of a file of the same package becomes a call of its loader.
 * What comes from another package is a global name that nothing defines, so the analysis takes it for unknown.
 */
import { type WrapperNames, wrapperNames } from "../node/commonjs/cjs-wrapper-names.js";
import { ownChecker } from "../checker/own-checker.js";
import { type NamedFiles, syntaxErrors } from "../checker/source-program.js";
import { editText, type TextEdit } from "../ir-option/edited-text.js";
import { typeErasure } from "../ir-option/typescript-text/erase-types.js";
import { isCommonJsSyntax } from "../ir-option/typescript-text/module-syntax.js";
import { resolvesToSourceBinding } from "../ir/analysis/ast-scope.js";
import { importSpecifier } from "../resolve/module-specifiers.js";
import { ts } from "../ts-api.js";
import type { PackageFile, PackageFiles } from "./package-files.js";

/** What another package or a module of Node gives. */
const OUTSIDE = "__reach_outside";
/** The function that gets all that the package exports. */
const PUBLISH = "__reach_publish";
const LOAD = "__reach_load";
export const ENTRY = "/js2-reach-entry.js";

/** How the names start that only the linked text has. */
export const MADE_UP = "__reach_";

export interface LinkedFile {
  readonly file: PackageFile;
  /** The file as it stands on the disk, or the JavaScript of a TypeScript file, which has other lines. */
  readonly source: ts.SourceFile;
  /** Of a CommonJS file. */
  readonly names: WrapperNames | undefined;
  readonly lateRequests: readonly LateRequest[];
}

/** An `import(…)`, or a `require(…)` in an ES module, which no module wrapper defines. */
interface LateRequest {
  readonly at: ts.CallExpression;
  /** Undefined for a name that is made at run time. */
  readonly specifier: string | undefined;
}

export interface LinkedPackage {
  readonly files: ReadonlyMap<string, LinkedFile>;
  /** What the names in `sources` mean. */
  readonly checker: ts.TypeChecker;
  readonly sources: readonly ts.SourceFile[];
  readonly entry: ts.SourceFile;
  /** Those that hold a CommonJS file. */
  readonly sloppy: ReadonlySet<ts.SourceFile>;
}

const isJson = (path: string): boolean => path.endsWith(".json");

export const isTypeScript = (path: string): boolean => /\.[cm]?tsx?$/.test(path);

const parse = (path: string, text: string): ts.SourceFile =>
  ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);

/** `file` as one of a program that has no other. */
const alone = (file: ts.SourceFile): ts.TypeChecker => namesOf([file], file, () => undefined);

/** `import a = require("b")` and `export = a` as a module of the language has them. */
function moduleSyntax(source: ts.SourceFile): string {
  const edits = source.statements.filter(isCommonJsSyntax).flatMap((statement): readonly TextEdit[] => {
    const start = statement.getStart();
    if (ts.isExportAssignment(statement)) return [[start, statement.expression.getStart(), "export default "]];
    const { name, isTypeOnly, modifiers, moduleReference } = statement as ts.ImportEqualsDeclaration;
    if (isTypeOnly) return [];
    const { expression } = moduleReference as ts.ExternalModuleReference;
    const imported = ts.isStringLiteral(expression)
      ? `import * as ${name.text} from ${expression.getText()};`
      : `const ${name.text} = require(${expression.getText()});`;
    return [[start, statement.end, imported + (modifiers ? ` export { ${name.text} };` : "")]];
  });
  return editText(source.text, edits).text;
}

/** The JavaScript of a TypeScript file, or its text as it stands where that has an error. */
function withoutTypes(fileName: string, text: string): string {
  const parsed = (code: string): ts.SourceFile => ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true);
  const written = parsed(text);
  if (syntaxErrors(written).length > 0) return text;
  const source = parsed(moduleSyntax(written));
  const erasure = { javaScriptName: undefined, hasEnum: true, hasJavaScript: true, olderDecorators: false };
  return editText(source.text, typeErasure(source, { checker: alone(source), ...erasure })).text;
}

function readFile(path: string, file: PackageFile): LinkedFile {
  const text = isJson(path) ? `module.exports = ${file.text.trim() || "{}"}` : file.text;
  const source = parse(path, isTypeScript(path) ? withoutTypes(path, text) : text);
  const names = ts.isExternalModule(source) ? undefined : wrapperNames(source);
  return { file, source, names, lateRequests: lateRequestsOf(source, names) };
}

/** `import(…)`, or `require(…)` where the file does not declare that name. */
export function isModuleRequest(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false;
  const { expression } = node;
  if (expression.kind === ts.SyntaxKind.ImportKeyword) return true;
  return ts.isIdentifier(expression) && expression.text === "require" && !resolvesToSourceBinding(expression);
}

function lateRequestsOf(source: ts.SourceFile, names: WrapperNames | undefined): LateRequest[] {
  const found: LateRequest[] = [];
  const visit = (node: ts.Node): void => {
    // `cjs-wrapper-names.ts` reads each `require` of a CommonJS file.
    if (isModuleRequest(node) && !(names && ts.isIdentifier(node.expression))) {
      const [name] = node.arguments;
      found.push({ at: node, specifier: name && ts.isStringLiteralLike(name) ? name.text : undefined });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** `text` in a function, as Node runs it, and the loaders of the files that it requires. */
function commonJsText({ file, source, names }: LinkedFile, isLoaded: (path: string) => boolean): string {
  const loaders = new Map<string, string>();
  // A `#!` line is no comment behind other code.
  let text = source.text.startsWith("#!") ? "//" : "";
  let copied = 0;
  for (const { specifier, call } of [...names!.requires].sort((a, b) => a.call.pos - b.call.pos)) {
    // `require("a")(require("b"))` holds another in its arguments, and `require("a")` does not.
    if (call.getStart() < copied) continue;
    const target = file.target(specifier);
    const own = target && "file" in target && isLoaded(target.file) ? target.file : undefined;
    if (own && !loaders.has(own)) loaders.set(own, `${LOAD}${loaders.size}`);
    text += source.text.slice(copied, call.getStart()) + (own ? `${loaders.get(own)}()` : OUTSIDE);
    copied = call.end;
  }
  text += source.text.slice(copied);
  const imports = [...loaders].map(([path, name]) => `import { ${LOAD} as ${name} } from ${JSON.stringify(path)};`);
  const module = "__reach_module";
  return (
    `${imports.join(" ")} const ${module} = { exports: {} }; export function ${LOAD}() { return ${module}.exports; } ` +
    `(function (exports, module) { ${text}\n}).call(${module}.exports, ${module}.exports, ${module});`
  );
}

/** Loads each of the files that code outside the package can load, and gives away what they export. */
function entryText(files: ReadonlyMap<string, LinkedFile>, published: Iterable<string>): string {
  const paths = [...published].filter((path) => files.has(path));
  const imports = paths.map((path, index) =>
    files.get(path)!.names
      ? `import { ${LOAD} as p${index} } from ${JSON.stringify(path)};`
      : `import * as p${index} from ${JSON.stringify(path)};`,
  );
  const values = paths.map((path, index) => (files.get(path)!.names ? `p${index}()` : `p${index}`));
  return `${imports.join("\n")}\n${PUBLISH}(${values.join(", ")});\nexport {};`;
}

/** The files that are loaded in a way that `commonJsText` does not link: what they export goes anywhere. */
function looselyLoaded(files: ReadonlyMap<string, LinkedFile>): string[] {
  const targetsOf = ({ file }: LinkedFile, specifiers: readonly (string | undefined)[]): string[] =>
    specifiers.flatMap((specifier) => {
      const target = specifier === undefined ? undefined : file.target(specifier);
      return target && "file" in target ? [target.file] : [];
    });
  const isOfOtherKind = (from: LinkedFile, to: string): boolean => !files.get(to)?.names !== !from.names;
  return [...files.values()].flatMap((from) => [
    ...targetsOf(from, requestsOf(from)).filter((to) => isOfOtherKind(from, to)),
    ...targetsOf(
      from,
      from.lateRequests.map(({ specifier }) => specifier),
    ),
  ]);
}

/** The modules that a file names in its `import` and `export` statements, or in `require`. */
export const requestsOf = ({ source, names }: LinkedFile): readonly string[] =>
  names
    ? names.requires.map(({ specifier }) => specifier)
    : source.statements.flatMap((statement) => importSpecifier(statement) ?? []);

export function linkPackage({ files: texts, entries }: Pick<PackageFiles, "files" | "entries">): LinkedPackage {
  const files = new Map([...texts].map(([path, file]) => [path, readFile(path, file)]));
  const isCommonJs = (path: string): boolean => files.get(path)?.names !== undefined;
  const linked = new Map(
    [...files].map(([path, file]) => [path, file.names ? parse(path, commonJsText(file, isCommonJs)) : file.source]),
  );
  const published = new Set([...entries, ...looselyLoaded(files)]);
  const entry = parse(ENTRY, entryText(files, published.size > 0 ? published : files.keys()));
  const sloppy = new Set([...linked.keys()].filter(isCommonJs).map((path) => linked.get(path)!));
  linked.set(ENTRY, entry);
  const moduleOf = (specifier: string, from: string): ts.SourceFile | undefined => {
    const target = linked.has(specifier) ? { file: specifier } : files.get(from)?.file.target(specifier);
    // A Python file is none of `files`: what it gives is unknown, like what another package does.
    return target && "file" in target ? linked.get(target.file) : undefined;
  };
  const sources = [...linked.values()];
  return { files, checker: namesOf(sources, entry, moduleOf), sources, entry, sloppy };
}

/** What the names in `sources` mean. */
function namesOf(
  sources: readonly ts.SourceFile[],
  entry: ts.SourceFile,
  moduleOf: (specifier: string, from: string) => ts.SourceFile | undefined,
): ts.TypeChecker {
  const options: ts.CompilerOptions = { allowJs: true, target: ts.ScriptTarget.Latest, module: ts.ModuleKind.ESNext };
  const program: NamedFiles = {
    getSourceFiles: () => sources,
    getCompilerOptions: () => options,
    moduleOf: (specifier) =>
      ts.isStringLiteralLike(specifier) ? moduleOf(specifier.text, specifier.getSourceFile().fileName) : undefined,
  };
  return ownChecker(program, entry);
}
