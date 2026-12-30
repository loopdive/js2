// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8853) A function keeps its source text only in a program that holds code that can read one, and never under
// `omitFunctionSource`, where every function answers the NativeFunction text (§20.2.3.5 step 4).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { irIntrinsicFuncRef } from "../src/ir/core/callable-bindings.js";
import type { IrFunction, IrInstr } from "../src/ir/core/nodes.js";
import { dropUnreadSourceTexts } from "../src/ir/program/function-source-demand.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { wasmGcStringLiterals } from "./helpers/wat-string-literals.js";

type Backend = "wasmgc" | "linear";
const BACKENDS = ["wasmgc", "linear"] as const;
const SLOW = 60_000;
const FUNCTIONS = `var o = { run: function markedSource(value) { return value; } }; var arrow = () => 5;`;
const NATIVE = "function () { [native code] }";

async function compiled(source: string, backend: Backend, omitFunctionSource?: boolean) {
  const result = await compile(source, {
    ...laneOptions(backend),
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    fileName: "test.js",
    allowJs: true,
    scriptGoal: true,
    emitWat: true,
    skipSemanticDiagnostics: true,
    // Else the top-level code runs while compiling, and the module has nothing left of it (#9059).
    deferTopLevelInit: true,
    ...(omitFunctionSource === undefined ? {} : { omitFunctionSource }),
  });
  expect(result.errors.map((error) => error.message)).toEqual([]);
  return result;
}

const MARK = "function markedSource";
/** WasmGC spells a string as an array of constants, linear memory as the UTF-16 units of a data segment. */
const keepsText = ({ binary, wat }: Awaited<ReturnType<typeof compiled>>, backend: Backend): boolean =>
  backend === "wasmgc"
    ? wasmGcStringLiterals(wat!).some((text) => text.includes(MARK))
    : Buffer.from(binary).includes(Buffer.from(MARK, "utf16le"));
const runs = (binary: Uint8Array) => {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
  expect(exports.__module_init).toBeTypeOf("function");
  expect(exports.__module_init as () => void).not.toThrow();
};

describe("#8853 — the source text of functions", () => {
  const uses: readonly (readonly [string, string, boolean])[] = [
    [
      "nothing converts a function",
      `if (o.run(3) !== 3 || arrow() !== 5 || o.run.name !== "markedSource") throw 1;`,
      false,
    ],
    ["String(f)", `if (String(o.run).indexOf("markedSource") < 0) throw 1;`, true],
    ["f + text", `if ((o.run + "").indexOf("markedSource") < 0) throw 1;`, true],
    ["f.toString()", `if (o.run.toString().indexOf("markedSource") < 0) throw 1;`, true],
    ["map(String)", `if ([o.run].map(String)[0].indexOf("markedSource") < 0) throw 1;`, true],
    [
      "f as a key",
      `var keyed = {}; keyed[o.run] = 1; if (Object.keys(keyed)[0].indexOf("markedSource") < 0) throw 1;`,
      true,
    ],
  ];
  it.each(BACKENDS.flatMap((backend) => uses.map((use) => [backend, ...use] as const)))(
    "is kept where the program can read it (%s): %s",
    async (backend, _use, use, kept) => {
      const result = await compiled(`${FUNCTIONS} ${use}`, backend);
      expect(keepsText(result, backend)).toBe(kept);
      runs(result.binary);
    },
    SLOW,
  );

  it.each(BACKENDS)(
    "is left out by omitFunctionSource, and conversions answer the NativeFunction text (%s)",
    async (backend) => {
      const native = JSON.stringify(NATIVE);
      const result = await compiled(
        `${FUNCTIONS} class C { method() {} }
         function* generator() {}
         var texts = [o.run, generator, C, new C().method, o.run.bind(o), Math.max, new Proxy(o.run, {})];
         for (var i = 0; i < texts.length; i++) if (Function.prototype.toString.call(texts[i]) !== ${native}) throw i + 10;
         if (String(o.run) !== ${native} || arrow + "" !== ${native} || o.run.toString() !== ${native}) throw 1;
         if (!isNaN(+o.run)) throw 2;
         try { Function.prototype.toString.call({}); throw 3; } catch (e) { if (!(e instanceof TypeError)) throw e; }
         o.run.toString = function () { return "own"; }; if (String(o.run) !== "own") throw 4;`,
        backend,
        true,
      );
      expect(keepsText(result, backend)).toBe(false);
      runs(result.binary);
    },
    SLOW,
  );

  it("is kept where only an async state reads it", () => {
    const at = (symbol: string, args: number[]) =>
      ({
        kind: "call",
        target: irIntrinsicFuncRef(symbol),
        args,
        result: null,
        resultType: null,
      }) as unknown as IrInstr;
    const block = {
      id: 0,
      blockArgs: [],
      blockArgTypes: [],
      instrs: [at("js.object.init-source-function", [1, 2])],
      terminator: { kind: "return", values: [] },
    };
    const creates = { params: [], resultTypes: [], blocks: [block] } as unknown as IrFunction;
    const reads = {
      blocks: [],
      asyncPlan: { states: [{ body: [at("js.object.source-text", [1])] }] },
    } as unknown as IrFunction;
    expect(dropUnreadSourceTexts([creates, reads])).toEqual([creates, reads]);
    expect(dropUnreadSourceTexts([creates])[0]!.blocks[0]!.instrs[0]).toMatchObject({
      target: irIntrinsicFuncRef("js.object.init-function"),
      args: [1],
    });
  });

  // (#9894)
  it("is left out by the command line's --omit-function-source", async () => {
    const directory = mkdtempSync(join(tmpdir(), "js2-omit-function-source-"));
    try {
      const file = join(directory, "main.js");
      writeFileSync(file, "export function main() { return String(main).length; }");
      const cli = [
        resolve("src/cli.ts"),
        file,
        "--standalone",
        "-o",
        directory,
        "--omit-function-source",
        "--no-optimize",
      ];
      execFileSync(process.execPath, ["--import", "tsx", ...cli], {
        stdio: "pipe",
        env: { ...process.env, JS2WASM_DEFAULT_PATH: "" },
      });
      const { instance } = await WebAssembly.instantiate(readFileSync(join(directory, "main.wasm")), {});
      expect((instance.exports.main as () => number)()).toBe(NATIVE.length);
    } finally {
      rmSync(directory, { recursive: true });
    }
  }, 120_000);
});
