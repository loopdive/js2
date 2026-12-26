// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) Starts the language server of the compiler for the JavaScript files of a window. All that is shown comes from it.
import * as vscode from "vscode";
import { LanguageClient, TransportKind } from "vscode-languageclient/node";

let client: LanguageClient | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const settings = vscode.workspace.getConfiguration("js2");
  const checksTypeScript = settings.get("typescript", false);
  const languages = ["javascript", "javascriptreact", ...(checksTypeScript ? ["typescript", "typescriptreact"] : [])];
  client = new LanguageClient(
    "js2",
    "js2 types",
    {
      module: context.asAbsolutePath("dist/server.mjs"),
      args: settings.get("fetchTypes", true) ? [] : ["--no-fetch"],
      transport: TransportKind.stdio,
    },
    {
      documentSelector: languages.flatMap((language) => [
        { scheme: "file", language },
        { scheme: "untitled", language },
      ]),
      synchronize: { fileEvents: vscode.workspace.createFileSystemWatcher("**/*.{js,mjs,jsx,ts,mts,tsx}") },
    },
  );
  await client.start();
}

export const deactivate = (): Promise<void> | undefined => client?.stop();
