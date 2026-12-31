// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Our checker asks for a global by name. Parse and bind that name's declarations together,
// including later augmentations. A TypeScript program still takes the entire declaration file.
import { DOM_INDEX, ECMASCRIPT, ECMASCRIPT_INDEX } from "../frontend/typescript-syntax/library.js";
import { ts } from "../ts-api.js";
import { DOM_LIB_NAME, getLibSource, HOSTLESS_LIB_NAME } from "./library-text.js";

type Language = ts.ScriptTarget | ts.CreateSourceFileOptions;
interface Names extends Pick<ReadonlyMap<string, ts.Symbol>, "get" | "keys"> {
  statements(): readonly ts.Statement[];
}
type BoundFile = ts.SourceFile & { readonly locals?: ReadonlyMap<string, ts.Symbol> };
const { bindSourceFile } = ts as unknown as {
  bindSourceFile(file: ts.SourceFile, options: ts.CompilerOptions): void;
};
const globals = new WeakMap<ts.SourceFile, Names>();
const libraries = new Map<string, ts.SourceFile>();
export const libraryGlobals = (file: ts.SourceFile): Names | undefined => globals.get(file);

interface Span {
  readonly pos: number;
  readonly end: number;
}

/** Preserve the location of every declaration, including that of a web-only name at the end of lib.d.ts. */
function move(node: ts.Node, distance: number): void {
  if (!distance) return;
  const shift = (range: ts.TextRange) => {
    range.pos += distance;
    range.end += distance;
  };
  const walk = (child: ts.Node) => {
    shift(child);
    ts.forEachChild(child, walk, (children) => {
      shift(children);
      children.forEach(walk);
    });
  };
  walk(node);
}

function locations(name: string, text: string) {
  const spans = new Map<string, Span[]>();
  let pos = 0;
  const add = (key: string, end: number) => {
    let own = spans.get(key);
    if (!own) spans.set(key, (own = []));
    own.push({ pos, end });
    pos = end;
  };
  for (const [key, end] of ECMASCRIPT_INDEX.rows) add(key, end);
  if (name === DOM_LIB_NAME) {
    for (const [key, end] of DOM_INDEX.rows) add(key, ECMASCRIPT.length + 1 + end);
  } else {
    // The small hostless console is written by js2, outside the imported library.
    const extra = ts.createSourceFile(name, text.slice(ECMASCRIPT.length), ts.ScriptTarget.ES2022);
    for (const statement of extra.statements) {
      const declaration = ts.isVariableStatement(statement) ? statement.declarationList.declarations[0] : statement;
      if (
        !declaration ||
        !(ts.isInterfaceDeclaration(declaration) || ts.isVariableDeclaration(declaration)) ||
        !ts.isIdentifier(declaration.name)
      )
        return;
      add(declaration.name.escapedText as string, ECMASCRIPT.length + statement.end);
    }
  }
  return spans;
}

/** Kept private to internal name and flow analysis. A full type check and modified libraries use the ordinary host. */
export function indexedLibrary(name: string, language: Language, options: ts.CompilerOptions) {
  if (name !== DOM_LIB_NAME && name !== HOSTLESS_LIB_NAME) return;
  const key = JSON.stringify([name, language, options]);
  const cached = libraries.get(key);
  if (cached) return cached;
  const text = getLibSource(name)!;
  const rows = locations(name, text);
  if (!rows) return;
  // Program discovery needs the original reference directives, independent of which names will be read.
  const source = ts.createSourceFile(name, text.slice(0, ECMASCRIPT_INDEX.header), language);
  Object.assign(source, { text, end: text.length });
  let symbols = new Map<string, ts.Symbol>();
  let complete: readonly ts.Statement[] | undefined;
  const load = (spans?: readonly Span[]) => {
    const parts = spans ? spans.map(({ pos, end }) => text.slice(pos, end)).join("") : text;
    const parsed: BoundFile = ts.createSourceFile(name, parts, language);
    bindSourceFile(parsed, options);
    parsed.statements.forEach((statement, i) => {
      if (spans) move(statement, spans[i]!.pos - statement.pos);
      Object.assign(statement, { parent: source });
    });
    if (spans) {
      for (const [key, symbol] of parsed.locals!) symbols.set(key, symbol);
    } else {
      const ordered = new Map<string, ts.Symbol>();
      for (const [key, symbol] of parsed.locals!) ordered.set(key, symbols.get(key) ?? symbol);
      symbols = ordered;
      complete = parsed.statements;
    }
  };
  // Enumeration needs every name in binder order (including hoisted functions). Bind the full text once,
  // preserving the symbols already given to callers that asked for individual names.
  globals.set(source, {
    statements() {
      if (!complete) load();
      return complete!;
    },
    keys() {
      if (!complete) load();
      return symbols.keys();
    },
    get(key) {
      if (!complete && !symbols.has(key)) {
        const spans = rows.get(key);
        if (spans) load(spans);
      }
      return symbols.get(key);
    },
  });
  libraries.set(key, source);
  return source;
}
