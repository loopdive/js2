// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { drainAndCaptureNativeStdout } from "../scripts/test262-native-drain.mjs";

// #6685 — what an asynchronous program prints, on the targets without a JavaScript host.

type Compiled = Awaited<ReturnType<typeof compile>>;

// test262-shaped async program: `$DONE → print → console.log(marker)` from a
// promise continuation.
const ASYNC_PROGRAM = `
  function print(message: string): void { console.log(message); }
  function $DONE(error?: string): void {
    if (error) print("Test262:AsyncTestFailure:" + error);
    else print("Test262:AsyncTestComplete");
  }
  async function body(): Promise<void> { await Promise.resolve(1); }
  body().then(() => $DONE(), (e: any) => $DONE(String(e)));
`;

async function build(options: Record<string, unknown>): Promise<Compiled> {
  const result = await compile(ASYNC_PROGRAM, {
    fileName: "issue-6685.ts",
    skipSemanticDiagnostics: true,
    ...options,
  });
  expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
  return result;
}

function importNames(result: Compiled): string[] {
  return WebAssembly.Module.imports(new WebAssembly.Module(result.binary)).map((i) => `${i.module}.${i.name}`);
}

function exportNames(result: Compiled): string[] {
  return WebAssembly.Module.exports(new WebAssembly.Module(result.binary)).map((e) => e.name);
}

/** The in-module stdout sink, read through the test262 harness's own drive (#7532); a throwing drain is rethrown. */
function readSink(instance: WebAssembly.Instance): string {
  const lines: string[] = [];
  const drainError = drainAndCaptureNativeStdout(instance.exports, (line: string) => lines.push(line));
  if (drainError != null) throw drainError;
  return lines.join("\n");
}

describe("#6685 console output of an asynchronous program", () => {
  it("is kept inside the module on standalone", async () => {
    const plain = await build({ target: "standalone" });
    expect(importNames(plain).filter((name) => name.includes("console_"))).toEqual([]);
    expect(exportNames(plain)).toEqual(expect.arrayContaining(["__stdout_prepare", "__stdout_char"]));
    const { instance } = await WebAssembly.instantiate(plain.binary, {});
    expect(readSink(instance)).toContain("Test262:AsyncTestComplete");
  });

  it("goes to fd_write on WASI", async () => {
    const plain = await build({ target: "wasi" });
    expect(importNames(plain).filter((name) => name.includes("console_"))).toEqual([]);
    expect(importNames(plain).some((name) => name.endsWith(".fd_write"))).toBe(true);
    expect(exportNames(plain).filter((name) => name.startsWith("__stdout_"))).toEqual([]);
  });
});
