// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11031: `process.chdir` and `process.umask` of a program whose files are its own, as Node answers on Linux. */
import { expect, it } from "vitest";
import { runOnIrPath } from "./helpers/ir-path-program.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const PROGRAM = `
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";
const nameOf = (run: () => unknown): unknown => { try { return run(); } catch (error: any) { return error.code; } };
// As in Node, a file is looked for from the directory itself, whatever a package puts in place of the function.
function ofReplaced(): string {
  const before = process.cwd();
  process.cwd = () => before;
  process.chdir("..");
  return readFileSync("test/note", "utf8");
}
function answers(): unknown[] {
  mkdirSync("/project/test", { recursive: true });
  process.chdir("/project");
  process.chdir("test");
  const before = process.umask(0o77);
  writeFileSync("note", "a");
  return [
    process.cwd(), resolve("x"), readFileSync("/project/test/note", "utf8"),
    before, statSync("note").mode & 0o777, process.umask(),
    nameOf(() => process.chdir("nowhere")), nameOf(() => process.chdir("note")), nameOf(() => process.chdir(1 as any)),
    process.cwd() === cwd() ? cwd() : "another", ofReplaced(),
  ];
}
console.log(JSON.stringify(answers()));
`;

it("moves the working directory within the program's own files", { timeout: 300_000 }, async () => {
  const { printed, errors } = await runOnIrPath(PROGRAM, { target: "standalone", platform: "node", privateFs: true });
  expect(errors).toEqual([]);
  const refused = ["ENOENT", "ENOTDIR", "ERR_INVALID_ARG_TYPE"];
  const expected = ["/project/test", "/project/test/x", "a", 0o22, 0o600, 0o77, ...refused, "/project/test", "a"];
  expect(JSON.parse(printed)).toEqual(expected);
});

// WASI tells no file's permissions, so what the mask does to a file only shows above.
it("still does so in a command", { timeout: 300_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(`
    import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
    import { relative, resolve } from "node:path";
    const root = process.cwd();
    const file = resolve("in/it/a");
    mkdirSync("in/it", { recursive: true });
    process.chdir("in");
    console.log(process.umask(0o77).toString(8), process.umask().toString(8), relative(root, process.cwd()));
    writeFileSync(file, "a");
    console.log(readFileSync(file, "utf8"));
    try { process.chdir("nowhere"); } catch (error) { console.log(error.code, error.syscall); }
  `);
  expect(wasi.lines).toEqual(node.lines);
});
