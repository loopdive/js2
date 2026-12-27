// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10042) The Monaco editor in the place of a snippet. Loaded when a visitor first edits one. */
import "monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution.js";
import "monaco-editor/esm/vs/basic-languages/python/python.contribution.js";
import "monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution.js";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import { fileLanguage } from "./file-language.js";
import { ignoreClipboardCancellations } from "./monaco-cancellations.js";

ignoreClipboardCancellations();
self.MonacoEnvironment = { getWorker: () => new editorWorker() };

// The colours that the homepage's snippets have before they are edited, on the background of the page.
monaco.editor.defineTheme("snippet", {
  base: "vs-dark",
  inherit: true,
  rules: [
    { token: "", foreground: "babed8" },
    { token: "comment", foreground: "717cb4" },
    { token: "keyword", foreground: "c792ea" },
    { token: "string", foreground: "c3e88d" },
    { token: "number", foreground: "f78c6c" },
    { token: "regexp", foreground: "89ddff" },
    { token: "type", foreground: "ffcb6b" },
    { token: "delimiter", foreground: "89ddff" },
  ],
  colors: {
    "editor.background": "#00000000",
    "editor.foreground": "#babed8",
    "editor.lineHighlightBorder": "#00000000",
    focusBorder: "#00000000",
  },
});

export interface SnippetEditor {
  value(): string;
  focus(): void;
  onChange(listener: () => void): void;
  dispose(): void;
}

/** Puts an editor with the `text` of the file into `host`, in the type of `code`, and as high as its text. */
export function createSnippetEditor(
  host: HTMLElement,
  { fileName, text, code }: { fileName: string; text: string; code: Element },
  onRun: () => void,
): SnippetEditor {
  const { fontFamily, fontSize, lineHeight } = getComputedStyle(code);
  const editor = monaco.editor.create(host, {
    value: text,
    language: fileLanguage(fileName),
    theme: "snippet",
    ariaLabel: fileName,
    fontFamily,
    fontSize: parseFloat(fontSize),
    lineHeight: parseFloat(lineHeight),
    tabSize: 2,
    tabFocusMode: true, // Tab leads on through the page, as with every other field.
    automaticLayout: true,
    minimap: { enabled: false },
    lineNumbers: "off",
    glyphMargin: false,
    folding: false,
    lineDecorationsWidth: 0,
    renderLineHighlight: "none",
    occurrencesHighlight: "off",
    guides: { indentation: false },
    overviewRulerLanes: 0,
    scrollBeyondLastLine: false,
    padding: { bottom: matchMedia("(pointer: coarse)").matches ? 44 : 0 }, // For Monaco's keyboard button on iOS.
    scrollbar: { vertical: "hidden", alwaysConsumeMouseWheel: false },
    wordWrap: "on",
  });
  const fit = (): void => void (host.style.height = `${editor.getContentHeight()}px`);
  editor.onDidContentSizeChange(fit);
  fit();
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, onRun);
  return {
    value: () => editor.getValue(),
    focus: () => editor.focus(),
    onChange: (listener) => void editor.onDidChangeModelContent(listener),
    dispose: () => {
      editor.getModel()?.dispose();
      editor.dispose();
    },
  };
}
