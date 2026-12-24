// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8844) What an `import()` loads is parsed and linked when it is loaded (§16.2.1.6.1.2): a module with an error is no
 * error of the program, and its import rejects. Such a module, and one that imports it, is left out of the compiled
 * program. A module the entry imports keeps its error: the program has none without it.
 *
 * An import rejects for what is wrong for certain: a name declared or exported twice, an import of a module that is not
 * there, or of a name that resolves to no binding or to several. The parser and the other early-error rules also report
 * valid JavaScript (an `await` in a computed class member name), so the program is refused where one of them reports a
 * module that an `import()` may load.
 */
import type { MultiTypedAST } from "../checker/index.js";
import {
  literalModuleOf,
  programDynamicImports,
  type LoadError,
  type UnlinkedModules,
} from "../ir/modules/dynamic-imports.js";
import {
  createModuleExports,
  isModuleRequest,
  type ModuleExports,
  type ModuleOf,
  type ModuleRequest,
} from "../ir/modules/module-export-resolution.js";
import { moduleRequests, type RequestsModule } from "../ir/modules/module-requests.js";
import { ts } from "../ts-api.js";
import { detectEarlyErrors } from "./early-errors/index.js";
import { repeatedModuleName } from "./early-errors/module-names.js";

interface LinkedProgram {
  readonly ast: MultiTypedAST;
  /** The modules left out, and what an import of each rejects with. */
  readonly unlinked: UnlinkedModules;
  /** Why the program cannot be compiled: an `import()` may load a module that may not load. */
  readonly refusal?: string;
}

/** Why a module is left out: what its import rejects with, or that this is not known. */
type Failure = LoadError | { readonly throws: "unknown"; readonly message: string };

const syntaxError = (message: string): LoadError => ({ throws: "%SyntaxError%", message });

/** `ast` without the modules that do not load. */
export function linkedProgram(ast: MultiTypedAST): LinkedProgram {
  const { checker, sourceFiles, entryFile: entrySource } = ast;
  const { deferred, targets } = programDynamicImports({ checker, sourceFiles, entrySource });
  if (deferred.size === 0) return { ast, unlinked: new Map() };
  const requests: Requests = {
    moduleOf: literalModuleOf(checker, sourceFiles),
    requestsModule: moduleRequests(checker),
    modules: deferred,
  };
  const moduleExports = createModuleExports(checker, sourceFiles);
  const textErrors = new Map([...deferred].map((module) => [module, textError(ast, module)]));
  const failed = new Map<ts.SourceFile, Failure>();
  // All modules load before any is linked.
  for (const module of deferred) {
    const failure =
      firstFailure(requests, module, (loaded) => textErrors.get(loaded)) ??
      firstFailure(requests, module, (loaded) => unresolvedName(moduleExports, loaded));
    if (failure) failed.set(module, failure);
  }

  const unlinked = new Map<ts.SourceFile, LoadError>();
  for (const [module, failure] of failed) if (failure.throws !== "unknown") unlinked.set(module, failure);
  const refused = [...targets.values()].flat().find(({ module }) => failed.get(module)?.throws === "unknown");
  const isLinked = (source: ts.SourceFile | undefined): boolean => source === undefined || !failed.has(source);
  return {
    ast: {
      ...ast,
      sourceFiles: sourceFiles.filter(isLinked),
      diagnostics: ast.diagnostics.filter(({ file }) => isLinked(file)),
      syntacticDiagnostics: ast.syntacticDiagnostics.filter(({ file }) => isLinked(file)),
    },
    unlinked,
    refusal: refused && `import() of a module that may not load: ${failed.get(refused.module)!.message}`,
  };
}

/** What is wrong with the text of `module`, a Module. */
function textError({ syntacticDiagnostics }: MultiTypedAST, module: ts.SourceFile): Failure | undefined {
  const repeated = repeatedModuleName(module);
  if (repeated !== undefined) return syntaxError(repeated);
  const reports = [
    ...syntacticDiagnostics
      .filter(({ file, category }) => file === module && category === ts.DiagnosticCategory.Error)
      .map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, "\n")),
    ...detectEarlyErrors(module, { moduleGoal: true })
      .filter(({ severity }) => severity !== "warning")
      .map(({ message }) => message),
  ];
  return reports[0] === undefined ? undefined : { throws: "unknown", message: `${module.fileName}: ${reports[0]}` };
}

/** How the modules that only an `import()` reaches request others. */
interface Requests {
  readonly moduleOf: ModuleOf;
  readonly requestsModule: RequestsModule;
  readonly modules: ReadonlySet<ts.SourceFile>;
}

/**
 * What fails first where `module` is loaded with all that it imports, in the order Node reads the files: a module, then
 * each module it requests, depth first. `failureOf`: what is wrong with one module itself.
 */
function firstFailure(
  requests: Requests,
  module: ts.SourceFile,
  failureOf: (module: ts.SourceFile) => Failure | undefined,
  visited = new Set<ts.SourceFile>(),
): Failure | undefined {
  if (visited.has(module) || !requests.modules.has(module)) return undefined;
  visited.add(module);
  const own = failureOf(module);
  if (own) return own;
  for (const statement of module.statements) {
    if (!isModuleRequest(statement) || !statement.moduleSpecifier || !requests.requestsModule(statement)) continue;
    const requested = requests.moduleOf(statement.moduleSpecifier);
    const failure = requested ? firstFailure(requests, requested, failureOf, visited) : missingModule(statement);
    if (failure) return failure;
  }
  return undefined;
}

/** `statement` names no module of the program. Another host may have a package, a built-in or JSON. */
function missingModule(statement: ModuleRequest): Failure {
  const { text } = statement.moduleSpecifier as ts.StringLiteral;
  const isAbsent = /^\.{0,2}\//.test(text) && !statement.attributes;
  const message = `${statement.getSourceFile().fileName} imports '${text}', which is no module of the program`;
  return { throws: isAbsent ? "%Error%" : "unknown", message };
}

/** §16.2.1.6.4 InitializeEnvironment steps 1 and 7: an indirect export or an import that resolves to no one binding. */
function unresolvedName({ importBinding, resolve }: ModuleExports, module: ts.SourceFile): LoadError | undefined {
  const unresolved = (name: ts.ModuleExportName, resolution: ReturnType<typeof resolve> | undefined) =>
    resolution === "missing" || resolution === "ambiguous"
      ? [`'${name.text}' resolves to no binding (${resolution})`]
      : [];
  const errors = module.statements.flatMap((statement) => {
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause))
      return statement.exportClause.elements
        .filter((specifier) => !ts.isTypeOnlyExportDeclaration(specifier))
        .flatMap(({ name }) => unresolved(name, resolve(module, name.text)));
    if (!ts.isImportDeclaration(statement) || !statement.importClause || statement.importClause.isTypeOnly) return [];
    const { importClause: clause } = statement;
    const named = clause.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : [];
    return [
      ...(clause.name ? unresolved(clause.name, importBinding(clause)) : []),
      ...named
        .filter((specifier) => !specifier.isTypeOnly)
        .flatMap((specifier) => unresolved(specifier.propertyName ?? specifier.name, importBinding(specifier))),
    ];
  });
  return errors[0] === undefined ? undefined : syntaxError(errors[0]);
}
