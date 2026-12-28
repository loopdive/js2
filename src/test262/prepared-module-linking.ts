// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9199) Which modules of a program cannot be linked (§16.2.1.6.1.2 Link), and why. A program whose entry requests one
 * is refused with a SyntaxError of the resolution phase; an `import()` of one rejects (`prepared-importable-modules.ts`).
 */
import type { MultiTypedAST } from "../checker/index.js";
import { sourceFailsToParse } from "../compiler.js";
import type { CompileError, CompileOptions } from "../index.js";
import { createModuleExports } from "../ir/modules/module-export-resolution.js";
import { moduleRequests } from "../shared/module-requests.js";
import { unlinkedName } from "../ir/modules/prepared-import-refusals.js";
import { ts } from "../ts-api.js";

/** The options that check a source as a module. */
export const forModule = <Options extends CompileOptions>(options: Options): Options => ({
  ...options,
  scriptGoal: false,
  inferModuleStrictArguments: true,
});

interface UnlinkedPlace {
  readonly node: ts.Node;
  readonly detail: string;
}

export interface ModuleLinking {
  /** The specifiers of the modules `module` requests, and the program's module each names. */
  requestsOf(module: ts.SourceFile): readonly (readonly [specifier: ts.Expression, requested?: ts.SourceFile])[];
  /** Whether `module` has a syntax or an early error under the Module goal. */
  failsToParse(module: ts.SourceFile): boolean;
  /** The first import or re-export of `module` that names no binding, or more than one. */
  unlinkedPlace(module: ts.SourceFile): UnlinkedPlace | undefined;
}

export function moduleLinking(ast: MultiTypedAST, options: CompileOptions): ModuleLinking {
  const moduleExports = createModuleExports(ast.names, ast.sourceFiles);
  const requests = moduleRequests(ast.names);
  const unlinkedPlace = (node: ts.Node): UnlinkedPlace | undefined => {
    const detail = unlinkedName(moduleExports, node);
    return detail === undefined ? ts.forEachChild(node, unlinkedPlace) : { node, detail };
  };
  return {
    requestsOf: (module) =>
      module.statements.flatMap((statement) =>
        (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
        statement.moduleSpecifier &&
        requests(statement)
          ? [[statement.moduleSpecifier, moduleExports.moduleOf(statement.moduleSpecifier)] as const]
          : [],
      ),
    failsToParse: (module) => sourceFailsToParse(module, ast, forModule(options)),
    unlinkedPlace,
  };
}

/**
 * The SyntaxError that linking the program's entry throws; undefined: it links, or has a syntax error of its own, which
 * the frontend reports, as an `import` in a Script is. A requested module's own syntax counts only where the caller asked for JavaScript's grammar
 * (`strictJsSyntax`): the early errors of a dependency are tolerated otherwise.
 */
export function linkError(ast: MultiTypedAST, options: CompileOptions): CompileError | undefined {
  const { entryFile } = ast;
  if (options.scriptGoal || !ts.isExternalModule(entryFile)) return undefined;
  const linking = moduleLinking(ast, options);
  const place = unlinkedRequest(linking, entryFile, options.strictJsSyntax === true);
  if (!place || linking.failsToParse(entryFile)) return undefined;
  const source = place.node.getSourceFile();
  const { line, character } = source.getLineAndCharacterOfPosition(place.node.getStart(source));
  const position = { file: source.fileName, line: line + 1, column: character + 1 };
  return { severity: "error", code: "prepared-module-link-error", message: place.detail, ...position };
}

/** The first place that keeps `entry`, or a module it requests, directly or not, from being linked. */
function unlinkedRequest(linking: ModuleLinking, entry: ts.SourceFile, parses: boolean): UnlinkedPlace | undefined {
  const reached = new Set([entry]);
  for (const module of reached) {
    for (const [node, requested] of linking.requestsOf(module)) {
      if (!requested || reached.has(requested)) continue;
      if (parses && linking.failsToParse(requested)) return { node, detail: `${node.getText()} has a syntax error` };
      reached.add(requested);
    }
    const place = linking.unlinkedPlace(module);
    if (place) return place;
  }
  return undefined;
}
