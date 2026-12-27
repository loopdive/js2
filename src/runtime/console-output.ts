// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9396) A standalone module has no import to print through. It keeps all text of its `console` calls since its
 * start, and this side shows what is new in it whenever the module's code has run.
 */
import { printedText, reportedText } from "../shared/contracts/native-output.js";

type Exports = Readonly<Record<string, unknown>>;

export interface PrintOptions {
  /** Receives what the program prints: whole lines, without the end of the last one. Default: `console.log`. */
  print?: (text: string) => void;
}

interface Printed extends Required<PrintOptions> {
  length: number;
}

/** By the module's own `__stdout_prepare`, which every view of its exports shares. */
const modules = new WeakMap<Function, Printed>();

function printedOf({ __stdout_prepare: key }: Exports): Printed | undefined {
  if (typeof key !== "function") return undefined;
  let printed = modules.get(key);
  if (!printed) modules.set(key, (printed = { length: 0, print: (text) => console.log(text) }));
  return printed;
}

/** What the module printed since the last call of `printConsoleOutput`. */
export const unshownText = (exports: Exports): string => printedText(exports, printedOf(exports)?.length);

/** Shows the lines that the module printed since the last call, on the console or where `print` once said. */
export function printConsoleOutput(exports: Exports, { print }: PrintOptions = {}): void {
  const printed = printedOf(exports);
  if (!printed) return;
  if (print) printed.print = print;
  const text = printedText(exports, printed.length);
  const report = reportedText(text);
  if (report) {
    // It is for whoever gets the error, and nothing goes on the line that it interrupts.
    printed.length += text.length;
    if (report.output) printed.print(report.output.replace(/\n$/, ""));
    return;
  }
  const end = text.lastIndexOf("\n");
  if (end < 0) return;
  printed.length += end + 1;
  printed.print(text.slice(0, end));
}
