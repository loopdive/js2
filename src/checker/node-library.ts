// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9832) The part of the web's type library that is true in Node too. */
import { ts } from "../ts-api.js";

/** The globals of a web page that Node 24 has as well. */
const NODE_GLOBALS: ReadonlySet<string> = new Set([
  "AbortController",
  "AbortSignal",
  "Blob",
  "BroadcastChannel",
  "ByteLengthQueuingStrategy",
  "CompressionStream",
  "CountQueuingStrategy",
  "Crypto",
  "CryptoKey",
  "CustomEvent",
  "DOMException",
  "DecompressionStream",
  "Event",
  "EventTarget",
  "File",
  "FormData",
  "Headers",
  "MessageChannel",
  "MessageEvent",
  "MessagePort",
  "Navigator",
  "Performance",
  "PerformanceEntry",
  "PerformanceMark",
  "PerformanceMeasure",
  "PerformanceObserver",
  "PerformanceObserverEntryList",
  "PerformanceResourceTiming",
  "ReadableByteStreamController",
  "ReadableStream",
  "ReadableStreamBYOBReader",
  "ReadableStreamBYOBRequest",
  "ReadableStreamDefaultController",
  "ReadableStreamDefaultReader",
  "Request",
  "Response",
  "SubtleCrypto",
  "TextDecoder",
  "TextDecoderStream",
  "TextEncoder",
  "TextEncoderStream",
  "TransformStream",
  "TransformStreamDefaultController",
  "URL",
  "URLSearchParams",
  "WebAssembly",
  "WebSocket",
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
  "navigator",
  "performance",
  "queueMicrotask",
  "setInterval",
  "setTimeout",
  "structuredClone",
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
 * Of `domLibrary`, the text of `lib.dom.d.ts`: the declarations of {@link NODE_GLOBALS} and the types they name. A type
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
    if (!NODE_GLOBALS.has(name) && !declarations.every(isType)) return;
    for (const declaration of declarations) {
      if (taken.has(declaration)) continue;
      taken.add(declaration);
      takeNamed(declaration);
    }
  };
  const takeNamed = (node: ts.Node): void => {
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) take(node.typeName.text);
    if (ts.isExpressionWithTypeArguments(node) && ts.isIdentifier(node.expression)) take(node.expression.text);
    ts.forEachChild(node, takeNamed);
  };
  NODE_GLOBALS.forEach(take);
  return statements
    .filter((statement) => taken.has(statement))
    .map(({ pos, end }) => domLibrary.slice(pos, end))
    .join("");
}
