// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9877) The program in the editor: its files, each in a model of its own, and the bar that switches between them. */
import "monaco-editor/esm/vs/basic-languages/python/python.contribution.js";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import { typescriptDefaults } from "monaco-editor/esm/vs/language/typescript/monaco.contribution.js";
import { isPythonFile } from "../../src/compiler/python-files.js";
import { withPythonModules } from "../../src/compiler/python-modules.js";
import { compile, compileMulti, type CompileError, type CompileOptions, type CompileResult } from "../../src/index.js";

const MARKER_OWNER = "js2-python";

const fileName = (path: string): string => path.split("/").pop()!;

function languageOf(path: string): string {
  if (isPythonFile(path)) return "python";
  if (/\.(?:m?js|cjs|jsx|tsx)$/i.test(path)) return "javascript";
  if (/\.json$/i.test(path)) return "json";
  if (/\.(?:md|markdown|txt|log)$/i.test(path)) return "plaintext";
  return "typescript";
}

/** The model for the file, which holds `text` afterwards. */
function modelWith(path: string, text: string): monaco.editor.ITextModel {
  const uri = monaco.Uri.parse(`file:///${path}`);
  const known = monaco.editor.getModel(uri);
  if (!known) return monaco.editor.createModel(text, languageOf(path), uri);
  if (known.getValue() !== text) known.setValue(text);
  return known;
}

export class EditorProgram {
  /** Empty for a program of one file. */
  readonly bar = document.createElement("div");
  private startFile = "";
  private models: ReadonlyMap<string, monaco.editor.ITextModel> = new Map();
  /** What stands for the Python files in the editor's own checks of TypeScript. */
  private readonly pythonTypes = new Map<string, monaco.IDisposable>();

  constructor(private readonly onChoose: (path: string) => void) {
    this.bar.className = "program-files";
  }

  /** The file that starts the program. */
  get entry(): string {
    return this.startFile;
  }

  has(path: string): boolean {
    return this.models.has(path);
  }

  model(path: string): monaco.editor.ITextModel {
    return this.models.get(path)!;
  }

  sources(): Record<string, string> {
    return Object.fromEntries([...this.models].map(([path, model]) => [path, model.getValue()]));
  }

  open(sources: Readonly<Record<string, string>>, entry: string): void {
    this.showErrors([]);
    this.pythonTypes.forEach((types) => types.dispose());
    this.pythonTypes.clear();
    this.startFile = entry;
    this.models = new Map(Object.entries(sources).map(([path, text]) => [path, modelWith(path, text)]));
    const buttons = [...this.models.keys()].map((path) => {
      const button = document.createElement("button");
      button.textContent = fileName(path);
      button.dataset.path = path;
      button.addEventListener("click", () => this.onChoose(path));
      return button;
    });
    this.bar.replaceChildren(...(buttons.length > 1 ? buttons : []));
  }

  /** Mark `path` as the file that the editor shows. */
  showChosen(path: string): void {
    for (const button of this.buttons()) button.setAttribute("aria-pressed", String(button.dataset.path === path));
  }

  async compile(options: CompileOptions): Promise<CompileResult> {
    const sources = this.sources();
    const { entry } = this;
    const isLoneScript = this.models.size === 1 && !isPythonFile(entry);
    const result = await (isLoneScript ? compile(sources[entry]!, options) : compileMulti(sources, entry, options));
    this.showErrors(result.errors);
    if (!isLoneScript) await this.updatePythonTypes(sources);
    return result;
  }

  /** Mark the errors in the Python files; the editor itself marks those in the others. */
  showErrors(errors: readonly CompileError[]): void {
    for (const [path, model] of this.models) {
      if (!isPythonFile(path)) continue;
      const markers = errors.filter(({ file }) => file === path).map((error) => markerOf(error, model));
      monaco.editor.setModelMarkers(model, MARKER_OWNER, markers);
    }
    for (const button of this.buttons())
      button.classList.toggle(
        "has-error",
        errors.some(({ file, severity }) => severity === "error" && file === button.dataset.path),
      );
  }

  /** The error as a line of text, with its file when there are several. */
  errorText({ file, line, column, severity, message }: CompileError): string {
    const place = file && this.models.size > 1 ? `${fileName(file)} ` : "";
    return `${place}L${line}:${column} [${severity}] ${message}`;
  }

  /** Let the editor check the calls of Python from TypeScript, with the types of the last Python that compiled. */
  private async updatePythonTypes(files: Record<string, string>): Promise<void> {
    if (Object.keys(files).every(isPythonFile)) return;
    const { program } = await withPythonModules({ files, entry: this.entry });
    for (const [path, text] of Object.entries(program.files)) {
      if (path in files) continue;
      this.pythonTypes.get(path)?.dispose();
      this.pythonTypes.set(path, typescriptDefaults.addExtraLib(text, `file:///${path}`));
    }
  }

  private buttons(): HTMLElement[] {
    return [...this.bar.children] as HTMLElement[];
  }
}

function markerOf({ message, line, column }: CompileError, model: monaco.editor.ITextModel): monaco.editor.IMarkerData {
  const start = model.validatePosition({ lineNumber: line, column });
  const { lineNumber } = start;
  const end = model.getWordAtPosition(start)?.endColumn ?? model.getLineMaxColumn(lineNumber);
  return {
    message,
    severity: monaco.MarkerSeverity.Error,
    startLineNumber: lineNumber,
    startColumn: start.column,
    endLineNumber: lineNumber,
    endColumn: end,
  };
}
