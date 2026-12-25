// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) `js2wasm lsp`: a language server on stdin and stdout that shows the types the compiler can tell while a file is
// written.
import type { Readable, Writable } from "node:stream";
import type { TypeCheck } from "../check-types.js";
import { Lines, type Position } from "../lines.js";
import { CheckerThread, type RunningCheck } from "./checker-thread.js";
import { diagnosticsOf, hoverOf, inlayHintsOf } from "./editor-view.js";
import { Connection } from "./json-rpc.js";

interface OpenDocument {
  readonly lines: Lines;
  /** Undefined where a newer text took the place of this one, or the file has a syntax error. */
  readonly check: Promise<TypeCheck | undefined>;
  cancel(): void;
}

interface AtDocument {
  readonly textDocument: { readonly uri: string; readonly version?: number };
}

/** While somebody types, a check starts only once they pause for this long. */
const PAUSE_MS = 150;
const FULL_TEXT = 1;

/** Resolves with the exit code when the client ends the connection. */
export function serveLanguage(input: Readable, output: Writable): Promise<number> {
  return new Promise((exit) => {
    const checker = new CheckerThread((error) => {
      console.error(error);
      exit(1);
    });
    const documents = new Map<string, OpenDocument>();
    let isShutDown = false;
    let refreshesHints = false;
    const end = (): void => void checker.stop().then(() => exit(isShutDown ? 0 : 1));

    const open = (uri: string, version: number | undefined, text: string, pause: number): void => {
      documents.get(uri)?.cancel();
      const lines = new Lines(text);
      let running: RunningCheck | undefined;
      let isWanted = true;
      const check = delay(pause).then(async () => {
        if (!isWanted) return undefined;
        running = checker.check(fileNameOf(uri), text);
        const result = await running.result;
        return isWanted && result?.syntaxProblems.length === 0 ? result : undefined;
      });
      const cancel = (): void => {
        isWanted = false;
        running?.cancel();
      };
      documents.set(uri, { lines, check, cancel });
      check
        .then((result) => {
          if (!result) return;
          connection.notify("textDocument/publishDiagnostics", {
            uri,
            version,
            diagnostics: diagnosticsOf(uri, lines, result),
          });
          if (refreshesHints) connection.request("workspace/inlayHint/refresh");
        })
        .catch((error: Error) =>
          connection.notify("window/logMessage", {
            type: 1,
            message: error.message,
          }),
        );
    };

    const answer = async <T>(
      { textDocument: { uri } }: AtDocument,
      view: (lines: Lines, check: TypeCheck) => T,
    ): Promise<T | undefined> => {
      const document = documents.get(uri);
      const check = await document?.check;
      return check && view(document!.lines, check);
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
      }: AtDocument & { contentChanges: readonly { text: string }[] }) =>
        open(uri, version, contentChanges.at(-1)!.text, PAUSE_MS),
      "textDocument/didClose": ({ textDocument: { uri } }: AtDocument) => {
        documents.get(uri)?.cancel();
        documents.delete(uri);
        connection.notify("textDocument/publishDiagnostics", {
          uri,
          diagnostics: [],
        });
      },
      "textDocument/hover": (at: AtDocument & { position: Position }) =>
        answer(at, (lines, check) => hoverOf(lines, check, at.position)),
      "textDocument/inlayHint": (at: AtDocument & { range: { start: Position; end: Position } }) =>
        answer(at, (lines, check) => inlayHintsOf(lines, check, at.range)),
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

/** The analysis goes by the extension: a document that was never saved is JavaScript. */
function fileNameOf(uri: string): string {
  const name = decodeURIComponent(uri.slice(uri.lastIndexOf("/") + 1)).replace(/[^\w.-]/g, "_");
  return /\.[cm]?[jt]sx?$/.test(name) ? name : `${name}.js`;
}
