// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8980) `compile(source, { ir: true })`: the package's way into the Prepared whole-program path.
 *
 * That path compiles JavaScript and exports number functions. So TypeScript loses its types here, after the checker has
 * read what the exports take and return, and the value bridge (`value-bridge-handles.ts`) carries everything else.
 */
import { analyzeMultiSource, type MultiTypedAST } from "../checker/index.js";
import type { ProjectModuleResolutions } from "../checker/multi-file-paths.js";
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import { applyOptimize, sourceFailsCompileGates } from "../compiler.js";
import type { CompileError, CompileOptions, CompileResult } from "../index.js";
import { compileMulti, requiredPreparedAbortBodies } from "../test262/test262-prepared-entry.js";
import { ts } from "../ts-api.js";
import { bridgedExports, type BridgedExport } from "../value-bridge-exports.js";
import { handleBridge, takesOnlyNumbers } from "../value-bridge-handles.js";
import { VALUE_BRIDGE_PREFIX } from "../shared/contracts/value-bridge-abi.js";
import { applyDefineSubstitutions } from "./define-substitution.js";
import { failResult, generateDts } from "./output.js";

export interface IrPathProgram {
  readonly files: Readonly<Record<string, string>>;
  readonly entry: string;
  /** The import edges of a package graph that was resolved on disk. */
  readonly resolutions?: ProjectModuleResolutions;
}

/** What the IR path takes from the caller; it refuses `sourceMap` itself. */
const FORWARDED = ["target", "sourceMap", "platform", "skipSemanticDiagnostics", "allocator"] as const;

const TYPESCRIPT = /(?<!\.d)\.([cm]?)tsx?$/;

const withoutTypes = (name: string): string => name.replace(TYPESCRIPT, ".$1js");

function stripTypes(fileName: string, text: string): string {
  if (!TYPESCRIPT.test(fileName)) return text;
  return ts.transpileModule(text, {
    fileName,
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      rewriteRelativeImportExtensions: true,
    },
  }).outputText;
}

function stripResolutions(resolutions: ProjectModuleResolutions): ProjectModuleResolutions {
  return Object.fromEntries(
    Object.entries(resolutions).map(([importer, edges]) => [
      withoutTypes(importer),
      Object.fromEntries(
        Object.entries(edges).map(([specifier, target]) => [
          specifier.startsWith(".") ? withoutTypes(specifier) : specifier,
          withoutTypes(target),
        ]),
      ),
    ]),
  );
}

function diagnosticRow(diagnostic: ts.Diagnostic, severity: CompileError["severity"]): CompileError {
  const at = diagnostic.file?.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
  return {
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
    line: (at?.line ?? 0) + 1,
    column: (at?.character ?? 0) + 1,
    severity,
    code: diagnostic.code,
    ...(diagnostic.file ? { file: diagnostic.file.fileName } : {}),
  };
}

/** The checker's errors in the TypeScript sources: errors where the ordinary path refuses the source, else warnings. */
function typeErrors(ast: MultiTypedAST, options: CompileOptions): CompileError[] {
  const typed = ast.sourceFiles.filter((source) => TYPESCRIPT.test(source.fileName));
  return typed.flatMap((source) => {
    const severity = sourceFailsCompileGates(source, ast, options) ? "error" : "warning";
    return ast.diagnostics
      .filter((diagnostic) => diagnostic.file === source && diagnostic.category === ts.DiagnosticCategory.Error)
      .map((diagnostic) => diagnosticRow(diagnostic, severity));
  });
}

/** Exports that are no functions have no form on this path. */
function lostExports(ast: MultiTypedAST, kept: readonly BridgedExport[]): CompileError[] {
  const module = ast.checker.getSymbolAtLocation(ast.entryFile);
  if (!module) return [];
  const names = new Set(kept.map(({ exportName }) => exportName));
  return ast.checker
    .getExportsOfModule(module)
    .filter((symbol) => !names.has(symbol.name) && (symbol.flags & ts.SymbolFlags.Type) === 0)
    .map((symbol) => ({
      message: `The IR path does not export '${symbol.name}': JavaScript can call exported functions that take and return data.`,
      line: 1,
      column: 1,
      severity: "warning",
      file: ast.entryFile.fileName,
    }));
}

/** The program's callable exports, under names of their own; without the bridge only those that take numbers. */
function callableExports(ast: MultiTypedAST, options: CompileOptions): BridgedExport[] {
  const js = !TYPESCRIPT.test(ast.entryFile.fileName);
  return bridgedExports(ast.entryFile, ast.checker, js, undefined, true)
    .filter((target) => (options.hostBridge ?? "auto") === "auto" || takesOnlyNumbers(target))
    .map((target, index) => ({ ...target, localName: `${VALUE_BRIDGE_PREFIX}e${index}`, from: undefined }));
}

/** The JavaScript form of a source, with the `define` substitutions made. */
function javaScriptOf(name: string, text: string, { define }: CompileOptions): string {
  return stripTypes(name, define ? applyDefineSubstitutions(text, define) : text);
}

export async function compileOnIrPath(program: IrPathProgram, options: CompileOptions): Promise<CompileResult> {
  const ast = analyzeMultiSource(
    { ...program.files },
    program.entry,
    undefined,
    { allowJs: true, skipSemanticDiagnostics: options.skipSemanticDiagnostics, platform: options.platform },
    program.resolutions,
  );
  const errors = typeErrors(ast, options);
  if (errors.some(({ severity }) => severity === "error")) return failResult(errors);

  const targets = callableExports(ast, options);
  errors.push(...lostExports(ast, targets));
  const files = Object.fromEntries(
    Object.entries(program.files).map(([name, text]) => [withoutTypes(name), javaScriptOf(name, text, options)]),
  );
  let entry = withoutTypes(program.entry);
  if (ts.isExternalModule(ast.entryFile)) {
    const directory = entry.slice(0, entry.lastIndexOf("/") + 1);
    const sources = handleBridge(
      targets,
      { program: `./${entry.slice(directory.length)}`, bridge: `./${VALUE_BRIDGE_PREFIX}values.js` },
      (pattern) => ast.sourceFiles.some((source) => pattern.test(source.text)),
    );
    files[`${directory}${VALUE_BRIDGE_PREFIX}values.js`] = sources.bridge;
    entry = `${directory}${VALUE_BRIDGE_PREFIX}entry.ts`;
    files[entry] = sources.entry;
  }

  const result = await compileMulti(files, entry, {
    allowJs: true,
    ...Object.fromEntries(FORWARDED.flatMap((key) => (options[key] === undefined ? [] : [[key, options[key]]]))),
    ...(program.resolutions ? { projectResolutions: stripResolutions(program.resolutions) } : {}),
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  const aborts = (requiredPreparedAbortBodies(result) ?? []).map(
    (row): CompileError => ({
      message: `Calling '${row.name}' stops the program: the IR path cannot compile it (${row.detail}).`,
      line: row.line,
      column: row.column,
      severity: "warning",
      code: row.code,
    }),
  );
  const own: CompileResult = {
    ...result,
    errors: [...errors, ...result.errors, ...aborts],
    dts: generateDts({ sourceFile: ast.entryFile }, { asyncFunctions: new Set() }),
  };
  return applyOptimize(own, options, ast.entryFile);
}
