// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9316) `js2 file.js`: what the program printed, what stderr says and the exit code.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runProgram, type RunRequest } from "../src/run/run-program.js";
import { yieldToRpc } from "./helpers/prepared-node-agreement.js";

const directory = mkdtempSync(join(tmpdir(), "js2-run-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

let programs = 0;
async function run(files: Record<string, string>, module = false, options: Partial<RunRequest> = {}) {
  await yieldToRpc();
  const root = join(directory, String(programs++));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  let out = "";
  let err = "";
  const request = { file: join(root, Object.keys(files)[0]!), module, libraries: [], ...options };
  const code = await runProgram(request, { out: (text) => (out += text), err: (text) => (err += text) });
  return { out, err, code };
}
const script = (text: string) => run({ "main.js": text });

describe("#9316 a script", () => {
  it("prints, also from jobs that run after it", async () => {
    const program = `Promise.resolve().then(() => console.log("later")); console.log("first");`;
    expect(await script(program)).toEqual({ out: "first\nlater\n", err: "", code: 0 });
  });

  it("names the class of an uncaught error, and keeps what it printed before", async () => {
    expect(await script(`console.log("before"); throw new TypeError("x");`)).toEqual({
      out: "before\n",
      err: "Uncaught TypeError\n",
      code: 1,
    });
    const own = `function Own(m) { this.message = m; } if (globalThis) throw new Own("x");`;
    expect(await script(own)).toMatchObject({ err: "Uncaught Own\n", code: 1 });
  });

  it("(#9354) says how long it took after what a quick build printed", async () => {
    const { out, err } = await run({ "main.js": `console.log("a");` }, false, { prefer: "quick-build", times: true });
    expect(out).toBe("a\n");
    expect(err).toMatch(/^js2: compiled in \d+\.\d ms, ran in \d+\.\d ms\n$/);
  });

  it("is sloppy code", async () => {
    expect(await script(`undeclared = 1; console.log("" + undeclared);`)).toMatchObject({ out: "1\n", code: 0 });
  });

  it("does not run with an early error", async () => {
    const { out, err, code } = await script(`console.log("no"); let a = 1; let a = 2;`);
    expect({ out, code }).toEqual({ out: "", code: 1 });
    expect(err).toMatch(/^SyntaxError: .*main\.js|^SyntaxError: .*program/);
  });

  it("says that the compiler lacks something, and calls it no error of the program", async () => {
    const { err, code } = await script(`console.log(/a{10001}/.test("a"));`);
    expect(code).toBe(1);
    expect(err).toMatch(/^js2: not supported yet: /);
  });
});

describe("#9316 a module", () => {
  it("links the files beside it and above it, and itself", async () => {
    const files = {
      "app/main.js": `import { up } from "../up.js"; import * as self from "./main.js"; import data from "./d.json" with { type: "json" };
        export const mine = 1; console.log(up, self.mine, data.n);`,
      "up.js": `export const up = "up";`,
      "app/d.json": `{ "n": 3 }`,
    };
    expect(await run(files, true)).toEqual({ out: "up 1 3\n", err: "", code: 0 });
  });

  it("loads a module when import() runs, and not before", async () => {
    const files = {
      "main.js": `import("./late.js").then((ns) => console.log(ns.name)); console.log("entry");`,
      "late.js": `console.log("late runs"); export const name = "late";`,
    };
    const expected = { out: "entry\nlate runs\nlate\n", err: "", code: 0 };
    expect(await run(files, true)).toEqual(expected);
    expect(await run(files, false)).toEqual(expected);
  });

  it("names a linked file that is missing", async () => {
    await expect(run({ "main.js": `import "./none.js";` }, true)).rejects.toThrow(/Cannot find module '.*none\.js'/);
  });
});
