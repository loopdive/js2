// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect } from "vitest";
import { drainAndCaptureNativeStdout } from "../../scripts/test262-native-drain.mjs";
import { compile } from "../../src/index.js";
import { buildCompiledImports } from "../../src/runtime.js";

/** The lines `run` prints through the function it is given, and `THREW` where it ends with an error. */
function linesOf(run: (print: (text: unknown) => void) => void): string[] {
  const lines: string[] = [];
  try {
    run((text) => void lines.push(...String(text).split("\n")));
  } catch {
    lines.push("THREW");
  }
  return lines.filter((line) => line.length > 0);
}

/** The lines that the JavaScript script `body` prints with `LOG` in js2 and, in a realm of its own, in Node. */
export async function scriptLinesOfBoth(body: string): Promise<{ js2: string[]; node: string[] }> {
  const source = `function LOG(s) { console.log(s); }\n${body}\n`;
  const result = await compile(source, {
    allowJs: true,
    fileName: "script.js",
    skipSemanticDiagnostics: true,
    deferTopLevelInit: true,
  });
  expect(result.success, result.errors.map(({ line, message }) => `L${line}: ${message}`).join("\n")).toBe(true);
  const imports = buildCompiledImports(result, { dateNow: Date.now }) as unknown as WebAssembly.Imports;
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, imports);
  const js2 = linesOf((print) => {
    try {
      (instance.exports.__module_init as () => void)();
    } finally {
      drainAndCaptureNativeStdout(instance.exports, print);
    }
  });
  return { js2, node: linesOf((log) => runInNewContext(source, { console: { log } })) };
}

/** The lines that the script `body` prints, and `THREW` where it ends with an error; Node has to print the same. */
export async function scriptLines(body: string): Promise<string[]> {
  const { js2, node } = await scriptLinesOfBoth(body);
  expect(js2).toEqual(node);
  return js2;
}
