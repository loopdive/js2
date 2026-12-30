// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9832) The part of the web's type library that is true in Node too. */
import { ts } from "../ts-api.js";

/** The globals of a web page that Node 24 has as well, and js2 for it. */
const NODE_GLOBALS: ReadonlySet<string> = new Set([
  "AbortController",
  "AbortSignal",
  "Blob",
  "Crypto",
  "CryptoKey",
  "CustomEvent",
  "DOMException",
  "Event",
  "EventTarget",
  "File",
  "FormData",
  "Headers",
  "ReadableStream",
  "ReadableStreamDefaultController",
  "ReadableStreamDefaultReader",
  "Request",
  "Response",
  "SubtleCrypto",
  "TextDecoder",
  "TextEncoder",
  "URL",
  "URLSearchParams",
  "WritableStream",
  "WritableStreamDefaultController",
  "WritableStreamDefaultWriter",
  "atob",
  "btoa",
  "clearInterval",
  "clearTimeout",
  "console",
  "crypto",
  "fetch",
  "performance",
  "queueMicrotask",
  "setInterval",
  "setTimeout",
  "structuredClone",
]);

/**
 * Those of Node that js2 lacks and other declarations name: only their types, so that a program which reads one as a value
 * still gets the checker's hint.
 */
const TYPES_ONLY: ReadonlySet<string> = new Set([
  "BroadcastChannel",
  "ByteLengthQueuingStrategy",
  "CompressionStream",
  "CountQueuingStrategy",
  "DecompressionStream",
  "MessageChannel",
  "MessageEvent",
  "MessagePort",
  "Performance",
  "PerformanceEntry",
  "PerformanceMark",
  "PerformanceMeasure",
  "PerformanceObserver",
  "PerformanceObserverEntryList",
  "PerformanceResourceTiming",
  "ReadableByteStreamController",
  "ReadableStreamBYOBReader",
  "ReadableStreamBYOBRequest",
  "TextDecoderStream",
  "TextEncoderStream",
  "TransformStream",
  "TransformStreamDefaultController",
  "WebSocket",
]);

const isType = (statement: ts.Statement): boolean =>
  ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement);

function namesOf(statement: ts.Statement): string[] {
  if (ts.isVariableStatement(statement))
    return statement.declarationList.declarations.map(({ name }) => (name as ts.Identifier).text);
  const { name } = statement as Partial<ts.NamedDeclaration>;
  return name && ts.isIdentifier(name) ? [name.text] : [];
}

/**
 * Of `domLibrary`, the text of `lib.dom.d.ts`: the declarations of {@link NODE_GLOBALS}, {@link TYPES_ONLY} and the types they name. A type
 * with a value that only a page has (`Window`, `Node`) stays out, so that a program can declare its own.
 */
export function nodePartOf(domLibrary: string): string {
  const { statements } = ts.createSourceFile("lib.dom.d.ts", domLibrary, ts.ScriptTarget.Latest);
  const byName = new Map<string, ts.Statement[]>();
  for (const statement of statements)
    for (const name of namesOf(statement)) byName.set(name, [...(byName.get(name) ?? []), statement]);
  const taken = new Set<ts.Statement>();
  const take = (name: string): void => {
    const declarations = byName.get(name) ?? [];
    const isValue = NODE_GLOBALS.has(name);
    if (!isValue && !TYPES_ONLY.has(name) && !declarations.every(isType)) return;
    for (const declaration of declarations) {
      if (taken.has(declaration) || (!isValue && !isType(declaration))) continue;
      taken.add(declaration);
      takeNamed(declaration);
    }
  };
  const takeNamed = (node: ts.Node): void => {
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) take(node.typeName.text);
    if (ts.isExpressionWithTypeArguments(node) && ts.isIdentifier(node.expression)) take(node.expression.text);
    ts.forEachChild(node, takeNamed);
  };
  for (const name of [...NODE_GLOBALS, ...TYPES_ONLY]) take(name);
  return statements
    .filter((statement) => taken.has(statement))
    .map(({ pos, end }) => domLibrary.slice(pos, end))
    .join("");
}
