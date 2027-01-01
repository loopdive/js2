// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) Finds what a WASI command uses of `process` and `node:fs`, and joins their library to it. */
import type { MultiTypedAST } from "../checker/index.js";
import { checkedModule } from "../ir/modules/module-export-resolution.js";
import type { ProvidedModule } from "../node/library/provided-modules.js";
import { LOADER_EXPORT } from "../shared/contracts/cjs-loader-abi.js";
import { ts } from "../ts-api.js";
import { isAmbient, type JavaScriptProgram, ownSources } from "../ir-option/javascript-program.js";
import type { ProgramNeed } from "../ir-option/program-needs.js";
import {
  PROCESS,
  STREAM_MEMBERS,
  SYSTEM_MODULES,
  type SystemModule,
  systemFile,
  systemTexts,
} from "./system-library.js";

export interface SystemUse {
  /** CommonJS calls need a loader that returns the same object as the default import. */
  readonly loaders: ReadonlySet<SystemModule>;
  /** The members of each module that the program names; all of them where it hands the module on. */
  readonly used: Readonly<Record<SystemModule, ReadonlySet<string>>>;
  /** The files that read the global `process`. */
  readonly readers: ReadonlySet<string>;
  /** The modules that each file imports, by the names it gives them. */
  readonly imports: ReadonlyMap<string, ReadonlyMap<string, SystemModule>>;
  /** What the program names of them that a command does not have. */
  readonly missing: readonly ProgramNeed[];
}

/** The module of a command that `specifier` names. */
export function systemModule(specifier: string): SystemModule | undefined {
  const name = specifier.replace(/^node:/, "");
  return Object.hasOwn(SYSTEM_MODULES, name) ? (name as SystemModule) : undefined;
}

/** What a command has of the module `specifier` by itself, undefined for a module of Node that it has not. */
export function providedModule(specifier: string, evaluation = false): ProvidedModule | undefined {
  const module = systemModule(specifier);
  if (!module) return;
  const members = new Set<string>(SYSTEM_MODULES[module]);
  // The Node launcher consumes the private eval record before exposing these values.
  if (evaluation && module === "process") for (const key of ["argv", "env"]) members.delete(key);
  return { members, objects: module === "process" ? STREAM_MEMBERS : undefined };
}

/** The name that `node` takes out of the object it reads, or undefined where it does something else with it. */
export function membersRead(node: ts.Expression): string[] | undefined {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return [parent.name.text];
  if (ts.isElementAccessExpression(parent) && parent.expression === node)
    return ts.isStringLiteralLike(parent.argumentExpression) ? [parent.argumentExpression.text] : undefined;
  if (ts.isTypeOfExpression(parent)) return [];
  if (!ts.isVariableDeclaration(parent) || parent.initializer !== node || !ts.isObjectBindingPattern(parent.name))
    return undefined;
  const names = parent.name.elements.map(({ dotDotDotToken, propertyName, name }) => {
    const key = propertyName ?? name;
    return !dotDotDotToken && ts.isIdentifier(key) ? key.text : undefined;
  });
  return names.includes(undefined) ? undefined : (names as string[]);
}

/** Whether `node` names what it declares, or a type. */
const isDeclaredName = (node: ts.Identifier): boolean =>
  ts.isPartOfTypeNode(node) ||
  (!ts.isShorthandPropertyAssignment(node.parent) && (node.parent as Partial<ts.NamedDeclaration>).name === node);

const symbolRead = (node: ts.Identifier, checker: ts.TypeChecker): ts.Symbol | undefined =>
  ts.isShorthandPropertyAssignment(node.parent)
    ? checker.getShorthandAssignmentValueSymbol(node.parent)
    : checker.getSymbolAtLocation(node);

class UseFinder implements SystemUse {
  readonly used: Record<SystemModule, Set<string>> = { process: new Set(), fs: new Set() };
  readonly readers = new Set<string>();
  readonly imports = new Map<string, Map<string, SystemModule>>();
  readonly missing: ProgramNeed[] = [];
  /** The names of a whole module in the file, by symbol. */
  private readonly wholes = new Map<ts.Symbol, { module: SystemModule; loader: boolean }>();
  readonly loaders = new Set<SystemModule>();

  constructor(private readonly checker: ts.TypeChecker) {}

  file(source: ts.SourceFile): void {
    for (const statement of source.statements) if (ts.isImportDeclaration(statement)) this.import(statement, source);
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) this.identifier(node, source);
      ts.forEachChild(node, visit);
    };
    for (const statement of source.statements) if (!ts.isImportDeclaration(statement)) visit(statement);
  }

  private import({ importClause, moduleSpecifier }: ts.ImportDeclaration, { fileName }: ts.SourceFile): void {
    const specifier = (moduleSpecifier as ts.StringLiteral).text;
    const module = systemModule(specifier);
    if (module === undefined || importClause?.isTypeOnly) return;
    // A project file or Node's full library already answered this import. Ambient types supply no code.
    const target = checkedModule(this.checker, moduleSpecifier);
    if (target && !target.isDeclarationFile) return;
    const imports = this.imports.get(fileName) ?? new Map<string, SystemModule>();
    this.imports.set(fileName, imports.set(specifier, module));
    const bindings = importClause?.namedBindings;
    const bind = (name: ts.Identifier, loader = false) => {
      this.wholes.set(this.checker.getSymbolAtLocation(name)!, { module, loader });
      if (loader) this.loaders.add(module);
    };
    if (importClause?.name) bind(importClause.name);
    if (bindings && ts.isNamespaceImport(bindings)) bind(bindings.name);
    if (!bindings || !ts.isNamedImports(bindings)) return;
    for (const { isTypeOnly, propertyName, name } of bindings.elements) {
      if (isTypeOnly) continue;
      const imported = (propertyName ?? name).text;
      if (imported === "default" || imported === LOADER_EXPORT) bind(name, imported === LOADER_EXPORT);
      else this.member(module, imported, name);
    }
  }

  private identifier(node: ts.Identifier, { fileName }: ts.SourceFile): void {
    if (isDeclaredName(node)) return;
    const symbol = symbolRead(node, this.checker);
    const binding = symbol && this.wholes.get(symbol);
    const module = binding?.module ?? (isBareProcess(node) && isGlobalSymbol(symbol) ? "process" : undefined);
    if (module === undefined) return;
    if (!binding) this.readers.add(fileName);
    const { parent } = node;
    const value = binding?.loader && ts.isCallExpression(parent) && parent.expression === node ? parent : node;
    for (const name of membersRead(value) ?? SYSTEM_MODULES[module]) this.member(module, name, node);
  }

  private member(module: SystemModule, name: string, at: ts.Node): void {
    if ((SYSTEM_MODULES[module] as readonly string[]).includes(name)) this.used[module].add(name);
    else this.missing.push({ what: module === "process" ? `'process.${name}'` : `'${name}' of 'node:${module}'`, at });
  }
}

/** Whether `name` reads a variable, not a member of that name. */
export function isBareName(name: ts.Identifier): boolean {
  const { parent } = name;
  if (ts.isPropertyAccessExpression(parent)) return parent.name !== name;
  return !(ts.isBindingElement(parent) && parent.propertyName === name);
}
export const isBareProcess = (name: ts.Identifier): boolean => name.text === "process" && isBareName(name);

/**
 * Whether a name such as `process` is not the program's own. Without Node's types the checker knows none, or takes the
 * `process` of `process.exitCode = 1` in JavaScript for its declaration.
 */
const isGlobalSymbol = (symbol: ts.Symbol | undefined): boolean =>
  (symbol?.declarations ?? []).every((it) => ts.isIdentifier(it) || isAmbient(it));

/** Whether `node` reads a variable that the program does not declare. */
export const isGlobalName = (node: ts.Identifier, checker: ts.TypeChecker): boolean =>
  !isDeclaredName(node) && isGlobalSymbol(symbolRead(node, checker));

/** TypeScript's "Cannot find name", "namespace" and "module", also with the advice to install node's types. */
const MISSING_TYPES: readonly number[] = [2304, 2307, 2503, 2580, 2591];
/** "Module has no exported member": the checker's declaration of `node:fs` knows an import by its new name alone. */
const MISSING_MEMBER: readonly number[] = [2305, 2614, 2724];
/**
 * "Property does not exist on type": the checker's own declarations of `process` know few of its members, and those it
 * takes from an assignment in JavaScript only that one.
 */
const MISSING_PROPERTY: readonly number[] = [2339, 2551];

/** Whether `diagnostic` misses the types of what the library has. What it lacks itself is in {@link SystemUse.missing}. */
export function missesSystem({ code, file, messageText, start = 0, length = 0 }: ts.Diagnostic): boolean {
  if (!file) return false;
  const message = ts.flattenDiagnosticMessageText(messageText, "");
  if (MISSING_MEMBER.includes(code)) return /"node:(?:fs|process)"/.test(message);
  if (MISSING_PROPERTY.includes(code)) return /\bNodeJS_|'typeof process'/.test(message);
  const name = file.text.slice(start, start + length).replace(/["']/g, "");
  return MISSING_TYPES.includes(code) && (name === "NodeJS" || systemModule(name) !== undefined);
}

/** What the program uses of the system's modules, or nothing when it uses none. */
export function systemUse(ast: MultiTypedAST): SystemUse | undefined {
  const finder = new UseFinder(ast.checker);
  ownSources(ast).forEach((source) => finder.file(source));
  return finder.readers.size || finder.imports.size ? finder : undefined;
}

/**
 * The checker takes `node:` in a text for a program that runs in Node and declares its modules, which would hide the
 * library's. A name of the same length keeps the places of errors.
 */
const withoutScheme = (specifier: string): string => specifier.replace(/^node:/, "node|");

/** `text` with the scheme taken from the specifiers of its `imports`. */
function withoutSchemes(text: string, imports: ReadonlyMap<string, SystemModule>): string {
  let changed = text;
  for (const statement of ts.createSourceFile("imports.js", text, ts.ScriptTarget.Latest).statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const { text: specifier, end } = statement.moduleSpecifier;
    if (!imports.has(specifier)) continue;
    const start = end - specifier.length - 1;
    changed = changed.slice(0, start) + withoutScheme(specifier) + changed.slice(end - 1);
  }
  return changed;
}

/** `program` with the library, and its imports of the system's modules resolved to it. */
export function joinSystem(program: JavaScriptProgram, use: SystemUse, evaluation = false): JavaScriptProgram {
  const { nameOf } = program;
  const files = { ...program.files };
  const resolutions = { ...program.resolutions };
  for (const [file, imports] of use.imports) {
    const name = nameOf(file);
    const targets = [...imports].map(([specifier, module]) => [withoutScheme(specifier), systemFile(module)]);
    resolutions[name] = { ...resolutions[name], ...Object.fromEntries(targets) };
    files[name] = withoutSchemes(files[name]!, imports);
  }
  for (const file of use.readers) {
    // Behind the program's own text, whose lines stay where they are.
    files[nameOf(file)] += `\nimport { ${PROCESS} as process } from "${systemFile("system")}";\n`;
  }
  const texts = systemTexts(use.used, use.loaders, evaluation);
  const imported = [...use.imports.values()].flatMap((imports) => [...imports.values()]);
  for (const module of new Set(["system", ...imported] as const)) files[systemFile(module)] = texts[module];
  return { ...program, files, resolutions };
}
