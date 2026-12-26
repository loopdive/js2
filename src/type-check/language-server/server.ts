// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) `js2wasm lsp`: a language server on stdin and stdout that shows the types the compiler can tell while a file is
// written.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Lines, type Position } from "../lines.js";
import { type CheckedProgram, CheckerThread, type RunningCheck } from "./checker-thread.js";
import { diagnosticsOf, hoverOf, inlayHintsOf, type View } from "./editor-view.js";
import { FetchedTypes } from "../fetched-types.js";
import { Connection } from "./json-rpc.js";

interface OpenDocument {
  readonly path: string;
  readonly version: number | undefined;
  readonly lines: Lines;
  /** Undefined where a newer check took the place of this one, or a file has a syntax error. */
  readonly view: Promise<View | undefined>;
  /** The files that the document's last check read. */
  files: ReadonlySet<string>;
  cancel(): void;
}

interface AtDocument {
  readonly textDocument: { readonly uri: string; readonly version?: number };
}

/** While somebody types, a check starts only once they pause for this long. */
const PAUSE_MS = 150;
const FULL_TEXT = 1;

export interface ServerOptions {
  /** Whether to get declarations from npm for packages that have none. */
  readonly fetches: boolean;
}

/** Resolves with the exit code when the client ends the connection. */
export function serveLanguage(input: Readable, output: Writable, { fetches }: ServerOptions): Promise<number> {
  return new Promise((exit) => {
    const checker = new CheckerThread((error) => {
      console.error(error);
      exit(1);
    });
    const types = new FetchedTypes();
    const documents = new Map<string, OpenDocument>();
    let isShutDown = false;
    let refreshesHints = false;
    const end = (): void => void checker.stop().then(() => exit(isShutDown ? 0 : 1));

    const open = (uri: string, version: number | undefined, text: string, pause: number): void => {
      const before = documents.get(uri);
      before?.cancel();
      const path = before?.path ?? pathOf(uri);
      const lines = new Lines(text);
      let running: RunningCheck | undefined;
      let isWanted = true;
      const view = delay(pause).then(async () => {
        if (!isWanted) return undefined;
        running = checker.check(path, new Map([...documents.values()].map((each) => [each.path, each.lines.text])));
        const checked = await running.result;
        if (!isWanted || !checked) return undefined;
        document.files = new Set(checked.paths.values());
        if (fetches)
          types
            .fetch(checked.undeclared)
            .then((hasMore) => hasMore && recheck())
            .catch(showError);
        const hasProblems = [...checked.check.values()].some(({ syntaxProblems }) => syntaxProblems.length > 0);
        return hasProblems ? undefined : viewOf(uri, lines, checked);
      });
      const cancel = (): void => {
        isWanted = false;
        running?.cancel();
      };
      const document: OpenDocument = { path, version, lines, view, files: before?.files ?? new Set([path]), cancel };
      documents.set(uri, document);
      view
        .then((result) => {
          if (!result) return;
          connection.notify("textDocument/publishDiagnostics", { uri, version, diagnostics: diagnosticsOf(result) });
          if (refreshesHints) connection.request("workspace/inlayHint/refresh");
        })
        .catch(showError);
    };

    const showError = ({ message }: Error): void => connection.notify("window/logMessage", { type: 1, message });

    /** Checks the documents again that use the file, or all of them. */
    const recheck = (changed?: OpenDocument): void => {
      for (const [uri, document] of [...documents])
        if (document !== changed && (!changed || document.files.has(changed.path)))
          open(uri, document.version, document.lines.text, PAUSE_MS);
    };

    const answer = async <T>({ textDocument: { uri } }: AtDocument, of: (view: View) => T): Promise<T | undefined> => {
      const view = await documents.get(uri)?.view;
      return view && of(view);
    };

    const connection: Connection = new Connection(input, output, {
      initialize: ({ capabilities }: { capabilities?: ClientCapabilities }) => {
        refreshesHints = capabilities?.workspace?.inlayHint?.refreshSupport === true;
        return {
          capabilities: {
            textDocumentSync: FULL_TEXT,
            hoverProvider: true,
            inlayHintProvider: true,
          },
          serverInfo: { name: "js2" },
        };
      },
      shutdown: () => {
        isShutDown = true;
      },
      exit: end,
      "textDocument/didOpen": ({
        textDocument: { uri, version, text },
      }: {
        textDocument: { uri: string; version: number; text: string };
      }) => open(uri, version, text, 0),
      "textDocument/didChange": ({
        textDocument: { uri, version },
        contentChanges,
      }: AtDocument & { contentChanges: readonly { text: string }[] }) => {
        open(uri, version, contentChanges.at(-1)!.text, PAUSE_MS);
        recheck(documents.get(uri));
      },
      "workspace/didChangeWatchedFiles": () => recheck(),
      "textDocument/didClose": ({ textDocument: { uri } }: AtDocument) => {
        const closed = documents.get(uri);
        closed?.cancel();
        documents.delete(uri);
        if (closed) recheck(closed);
        connection.notify("textDocument/publishDiagnostics", {
          uri,
          diagnostics: [],
        });
      },
      "textDocument/hover": (at: AtDocument & { position: Position }) =>
        answer(at, (view) => hoverOf(view, at.position)),
      "textDocument/inlayHint": (at: AtDocument & { range: { start: Position; end: Position } }) =>
        answer(at, (view) => inlayHintsOf(view, at.range)),
    });
    input.on("end", end);
  });
}

interface ClientCapabilities {
  readonly workspace?: {
    readonly inlayHint?: { readonly refreshSupport?: boolean };
  };
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function viewOf(uri: string, lines: Lines, { entry, paths, check }: CheckedProgram): View {
  return {
    lines,
    check: check.get(entry)!,
    fileOf: ({ file }) => {
      const isOther = file !== entry;
      return { uri: isOther ? pathToFileURL(paths.get(file)!).href : uri, text: check.get(file)!.text, isOther };
    },
  };
}

/** With links resolved. The analysis goes by the extension: a document that was never saved is JavaScript. */
function pathOf(uri: string): string {
  const path = uri.startsWith("file:")
    ? fileURLToPath(uri)
    : resolve(decodeURIComponent(uri.slice(uri.lastIndexOf("/") + 1)).replace(/[^\w.-]/g, "_"));
  const named = /\.[cm]?[jt]sx?$/.test(path) ? path : `${path}.js`;
  try {
    return realpathSync(named);
  } catch {
    return named;
  }
}
