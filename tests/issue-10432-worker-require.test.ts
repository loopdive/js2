// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { threadedSource } from "../src/compiler/worker-programs.js";
import { compileProject } from "../src/index.js";
import { resolveProject } from "../src/project-resolution.js";
import { printed } from "./helpers/commands-with-threads.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";

const root = mkdtempSync(join(tmpdir(), "js2-worker-require-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
function write(file: string, text: string) {
  const path = join(root, file);
  writeFileSync(path, text);
  return path;
}

write("child.cjs", `module.exports = require("worker_threads");`);
const entry = write(
  "main.cjs",
  `
  function load() { return require("node:worker_threads"); }
  const other = require("./child.cjs");
  console.log(load() === other, other.isMainThread, other.threadId);
  const { Worker: Start } = load();
  const worker = new Start("require('worker_threads').parentPort.postMessage(42)", { eval: true });
  worker.on("message", value => console.log(value));
`,
);

it("links both files of a command and discovers the child program", () => {
  const { program, failures } = resolveProject(entry, { target: "wasi" });
  expect(failures).toEqual([]);
  const linked = threadedSource(program.files);
  expect(linked?.texts).toEqual(["require('worker_threads').parentPort.postMessage(42)"]);
  expect(linked?.unknown).toEqual([]);
  expect(threadedSource(resolveProject(entry, { target: "standalone" }).program.files)).toBeUndefined();
});

it("leaves a shadowed require alone alongside a static import", () => {
  const files = {
    "input.js": `import { threadId } from "worker_threads";
    function require(other) { return other; }
    console.log(require("worker_threads"), threadId);`,
  };
  const linked = threadedSource(files);
  expect(linked?.files["input.js"]).toContain('console.log(require("worker_threads"), threadId)');
  expect(linked?.files["input.js"]).not.toContain('from "worker_threads"');
});

it("runs a CommonJS dependency and worker on the command host as in Node", async () => {
  const native = execFileSync(process.execPath, [entry], { encoding: "utf8", timeout: 30_000 });
  expect(native).toBe("true true 0\n42\n");
  await yieldToRpc();
  const result = await compileProject(entry, {
    target: "wasi",
    ir: true,
    prefer: "quick-build",
    skipSemanticDiagnostics: true,
  });
  expect(result.errors.filter((e) => e.severity === "error")).toEqual([]);
  expect(printed(result.binary)).toBe(native);
}, 300_000);
