// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9801) What a name means that no scope around it declares: a global of the library or of another script, found in the
 * tables that TypeScript's binder leaves at the program's files. (#10009) All of its declarations have one symbol.
 */
import { libraryGlobals } from "./library-globals.js";
import { ts } from "../ts-api.js";
import type { SourceProgram } from "./source-program.js";
import type { CommonJsFile } from "./private-script-names.js";

type Table = ReadonlyMap<string, ts.Symbol>;
/** The binder's fields, which TypeScript's public types leave out. */
type BoundFile = ts.SourceFile &
  CommonJsFile & {
    readonly locals?: Table;
    readonly jsGlobalAugmentations?: Table;
  };

const { SymbolFlags } = ts;
/** What a symbol of a kind cannot share its name with: two of these are two symbols. */
const EXCLUDED = (
  [
    "BlockScopedVariable",
    "FunctionScopedVariable",
    "Property",
    "EnumMember",
    "Function",
    "Class",
    "Interface",
    "RegularEnum",
    "ConstEnum",
    "ValueModule",
    "Method",
    "GetAccessor",
    "SetAccessor",
    "TypeAlias",
    "Alias",
  ] as const
).map((kind) => [SymbolFlags[kind], SymbolFlags[`${kind}Excludes`]] as const);

const excludedBy = (flags: ts.SymbolFlags): number =>
  EXCLUDED.reduce((excluded, [kind, others]) => (flags & kind ? excluded | others : excluded), 0);

/** The symbol of all `parts` that can share a name with those before them, the first of which is never left out. */
function joined(parts: readonly ts.Symbol[]): ts.Symbol {
  const [first, ...others] = parts as readonly [ts.Symbol, ...ts.Symbol[]];
  let { flags } = first;
  const together = [first];
  for (const part of others) {
    if (flags & excludedBy(part.flags)) continue;
    flags |= part.flags;
    together.push(part);
  }
  if (together.length === 1) return first;
  const values = together.flatMap(({ valueDeclaration }) => valueDeclaration ?? []);
  return Object.assign(Object.create(Object.getPrototypeOf(first) as object) as ts.Symbol, first, {
    flags,
    declarations: together.flatMap(({ declarations }) => declarations ?? []),
    valueDeclaration: values.find((node) => !ts.isModuleDeclaration(node)) ?? values[0],
    members: joinedTables(together.flatMap(({ members }) => (members as Table | undefined) ?? [])),
    exports: joinedTables(together.flatMap((part) => (part.exports as Table | undefined) ?? [])),
  });
}

function joinedTables(tables: readonly Table[]): Table | undefined {
  if (tables.length < 2) return tables[0];
  const keys = new Set(tables.flatMap((table) => [...table.keys()]));
  return new Map([...keys].map((key) => [key, joined(tables.flatMap((table) => table.get(key) ?? []))]));
}

const isLibraryFunction = ({ valueDeclaration: node }: ts.Symbol): boolean =>
  node !== undefined && ts.isFunctionDeclaration(node) && node.getSourceFile().isDeclarationFile;

/** (#9812) A script's function replaces the library's of that name (§16.1.7): it is no overload of it. */
const withoutReplaced = (parts: readonly ts.Symbol[]): readonly ts.Symbol[] =>
  parts.some((part) => part.flags & SymbolFlags.Function && !isLibraryFunction(part))
    ? parts.filter((part) => !isLibraryFunction(part))
    : parts;

export interface GlobalNames {
  readonly all: () => ts.Symbol[];
  readonly named: (key: string) => ts.Symbol | undefined;
  /** The symbol of all declarations of what `symbol` stands for. */
  readonly merged: (symbol: ts.Symbol) => ts.Symbol;
}

/** The globals that the scripts and declaration files of `program` declare. */
export function globalNames(program: Pick<SourceProgram, "getSourceFiles">): GlobalNames {
  const tables = program.getSourceFiles().flatMap((file: BoundFile) => {
    const isModule = ts.isExternalModule(file) || file.commonJsModuleIndicator !== undefined;
    return [isModule ? undefined : (libraryGlobals(file) ?? file.locals), file.jsGlobalAugmentations].flatMap(
      (table) => table ?? [],
    );
  });
  const found = new Map<string, ts.Symbol | undefined>();
  const whole = new Map<ts.Symbol, ts.Symbol>();
  const named = (key: string): ts.Symbol | undefined => {
    if (found.has(key)) return found.get(key);
    const parts = withoutReplaced(tables.flatMap((table) => table.get(key) ?? []));
    const symbol = parts.length > 0 ? joined(parts) : undefined;
    found.set(key, symbol);
    const isPart = ({ declarations }: ts.Symbol) => symbol!.declarations?.includes(declarations?.[0] as ts.Declaration);
    for (const part of parts) if (isPart(part)) whole.set(part, symbol!);
    return symbol;
  };
  return {
    all: () => [...new Set(tables.flatMap((table) => [...table.keys()]))].flatMap((key) => named(key) ?? []),
    named,
    merged: (symbol) => (named(symbol.escapedName as string) ? (whole.get(symbol) ?? symbol) : symbol),
  };
}
