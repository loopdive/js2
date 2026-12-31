// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { withNodeModules } from "../src/node-library/with-node-modules.js";
import { loadTestGraph } from "../scripts/node-tests/graph.mts";
import { NodeLibrary } from "../scripts/node-lib/lib-source.mts";
import { nodeTestRunner } from "./helpers/node-test-files.js";
import { commands } from "./helpers/commands-with-threads.js";
import { runWasiModule } from "./helpers/wasi-command.js";

const script = `
  const p = Promise.resolve(input.value);
  check(p, Object, () => input.value);
  p.then(n => record(n, input.value));
`;
const program = `
import vm from "node:vm";
const input = { value: 41 };
const record = (n, current) => console.log("callback", n, current);
let read;
function check(p, other, use) {
  console.log("foreign", other !== Object, p instanceof Promise, typeof p.then);
  read = use;
}
const p = vm.runInNewContext(${JSON.stringify(script)}, { input, record, check });
input.value++;
console.log("result", p instanceof Promise, typeof p.then, read());
try { vm.runInNewContext("const message = 'other'; throw new TypeError(message)"); }
catch (err) { console.log("error", err.name, err.message, err instanceof TypeError); }
`;

it.each(["wasi", "linear"] as const)(
  "executes the Script and its closures in a foreign realm on %s",
  async (target) => {
    const expected = execFileSync(process.execPath, ["--input-type=module", "-e", program], { encoding: "utf8" });
    expect(expected).toBe(
      "foreign true false function\nresult false function 42\nerror TypeError other false\ncallback 41 42\n",
    );
    const { binary } = await commands(program, {
      target,
      fileName: "main.mjs",
      ir: true,
      skipSemanticDiagnostics: true,
    });
    expect(await runWasiModule(binary, { args: ["main.mjs"] })).toEqual({ status: 0, out: expected, err: "" });
  },
  600_000,
);

it.each([
  ["const x = 1; callerSecret + x", "{}"],
  ["const x = 1; () => callerSecret", "{other: 1}"],
  ["let x = 2; value = x", "{value: 1}"],
  ["const x = 1; process.exit(x)", "{}"],
  ["const x = 1; eval('x')", "{}"],
  ["Promise.resolve(2)", "{Promise: Fake}"],
  ["const x = 1; f(x)", "{ get f() { return fn; } }"],
  ["const x = 1; f(x)", "{ ...obj }"],
  ["const x = 1; f(x)", "obj"],
  ["const x = 1; this", "{}"],
  ["const x = 1; arguments", "{}"],
])("refuses a Script that requires access outside its inputs (%s with %s)", async (text, sandbox) => {
  const source = `import vm from "vm"; const callerSecret = 1; vm.runInNewContext(${JSON.stringify(text)}, ${sandbox});`;
  await expect(withNodeModules({ files: { "user.js": source } })).rejects.toThrow("vm");
});

it("links strict CommonJS scripts through the same vm module and observes both outcomes", async () => {
  const root = mkdtempSync(join(tmpdir(), "js2-vm-scripts-"));
  const runner = await nodeTestRunner();
  try {
    mkdirSync(join(root, "test"));
    mkdirSync(join(root, "lib"));
    const main = join(root, "test", "main.js");
    const use = `'use strict'; const vm = require('node:vm');`;
    const fixture = (text: string) => writeFileSync(main, use + text);
    for (const n of [42, 0]) {
      fixture(`const add = n => n + 1;
        const answer = vm.runInNewContext("const x = add(41); [x, Object]", {add});
        if (answer[0] !== ${n} || answer[1] === Object) throw new Error("wrong result");`);
      const { row, exitCode, phases } = await runner.compare(root, "main.js");
      expect(phases).toEqual(["compile", "run"]);
      expect(exitCode).toBe(n ? 0 : 1);
      expect(row.status).toBe(n ? "pass" : "fail");
    }
    const graph = () => loadTestGraph(main, root, new NodeLibrary(root));
    fixture('vm.runInNewContext("Promise.reject(1)", {});');
    expect(graph().unverified.join()).toContain("rejection");
    fixture("vm.runInNewContext(text, {});");
    expect(graph().missingModules).toContain("vm");
    fixture("const value = vm[method]();");
    expect(graph().missingModules).toContain("vm");
  } finally {
    runner.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 300_000);
