// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A notebook as files: `main.py` in Jupytext's percent format, which plain Python runs too, and TypeScript files beside
 * it. A line `# %%` begins a cell, `# %% [markdown]` one of text, and `# %% [typescript] chart.ts` shows that file.
 */
export interface Cell {
  readonly kind: "python" | "text" | "file";
  /** Of a file. */
  readonly name?: string;
  text: string;
}

const HEAD = /^# %%(?: \[(markdown|typescript)\])?(?: (.+))?$/;

export function cellsOf(main: string, files: Readonly<Record<string, string>>): Cell[] {
  const cells: Cell[] = [];
  let lines: string[] = [];
  for (const line of main.split("\n")) {
    const head = HEAD.exec(line);
    if (!head) {
      lines.push(line);
      continue;
    }
    finish(cells, lines);
    lines = [];
    const [, kind, name] = head;
    if (kind === "typescript") cells.push({ kind: "file", name: name!, text: files[name!]!.trimEnd() });
    else cells.push({ kind: kind ? "text" : "python", text: "" });
  }
  finish(cells, lines);
  return cells;
}

function finish(cells: readonly Cell[], lines: readonly string[]): void {
  const cell = cells.at(-1);
  if (!cell || cell.kind === "file") return;
  const text = lines.join("\n").trim();
  cell.text = cell.kind === "text" ? text.replace(/^# ?/gm, "") : text;
}

/** What the program prints in front of the output of the cell with that number. */
const MARK = "\u0001";

export interface NotebookProgram {
  readonly files: Readonly<Record<string, string>>;
  readonly entry: string;
  /** The cell that has the line of the file, and its line there. */
  place(file: string | undefined, line: number): { readonly cell: number; readonly line: number };
}

/** The cells as one program: those in Python are one module, each behind a line that says which cell prints. */
export function programOf(cells: readonly Cell[]): NotebookProgram {
  const entry = "main.py";
  const files: Record<string, string> = {};
  const starts: { readonly cell: number; readonly line: number }[] = [];
  const main: string[] = [];
  cells.forEach(({ kind, name, text }, cell) => {
    if (kind === "file") files[name!] = text;
    if (kind !== "python") return;
    main.push(`print("\\x01${cell}")`);
    starts.push({ cell, line: main.length });
    main.push(...text.split("\n"));
  });
  files[entry] = main.join("\n");
  return {
    files,
    entry,
    place: (file, line) => {
      if (file !== undefined && file !== entry) return { cell: cells.findIndex(({ name }) => name === file), line };
      const start = starts.findLast((each) => each.line < line) ?? starts[0]!;
      return { cell: start.cell, line: line - start.line };
    },
  };
}

/** Gives each printed line to the cell that printed it. */
export function outputByCell(write: (cell: number, line: string) => void): (line: string) => void {
  let cell = 0;
  return (line) => {
    if (line.startsWith(MARK)) cell = Number(line.slice(MARK.length));
    else write(cell, line);
  };
}
