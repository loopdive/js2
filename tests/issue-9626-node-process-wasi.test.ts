// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9626 — Node's `process` in a WASI command: its events, its end, its streams and its clock.

import { describe, expect, it } from "vitest";
import { providedModule } from "../src/ir-option/system-program.js";
import { joinNodeModules } from "../src/node-library/module-files.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

describe("#9626 whose `process` a command gets", () => {
  const isNodes = (text: string): boolean => {
    const program = { files: { "program.ts": text } };
    return joinNodeModules(program, { provided: providedModule }) !== program;
  };

  it.each([
    `process.stdout.write("x")`,
    `const out = process.stdout; out.write("x")`,
    `const stdout = process.stdout; stdout.write("x")`,
    `const { stdout: out } = process; out.write("x")`,
    `import { stdout } from "node:process"; stdout.write("x")`,
    `for await (const part of process.stdin) process.stderr.write(part)`,
    `const result = { stdout: 1 }; process.exitCode = 2`,
    `const process = { on() {} }; process.on("exit")`,
    `const { process } = made; process.on("exit")`,
    `function run(process) { process.on("exit"); }`,
    `interface Job { process: string }`,
    `process.stdin.setEncoding("utf8").on("data", f).on("end", g)`,
  ])("keeps the small one for %s", (text) => expect(isNodes(text)).toBe(false));

  it.each([
    `process.on("exit", () => {})`,
    `process.hrtime()`,
    `process.stdout.end("x")`,
    `const out = process.stdout; out.end("x")`,
    `const { stdout: out } = process; out.on("finish", f)`,
    `process.stdin.pipe(process.stdout)`,
    `import process from "node:process"; process.stdout.isTTY`,
    `print(process.stdout)`,
    `process.stdin.setEncoding("utf8").pipe(target)`,
    `const input = process.stdin.setEncoding("utf8"); input.pipe(target)`,
    `export const out = process.stdout`,
    `let out; ({ stdout: out } = process); out.end()`,
    `declare const process: any; process.on("exit", f)`,
  ])("takes Node's for %s", (text) => expect(isNodes(text)).toBe(true));
});

const PROGRAM = `const say = (...parts) => process.stdout.write(parts.join(" ") + "\\n");
const parent = Object.getPrototypeOf(process);
say("before", parent.constructor.name);
let ends = 0;
process.on("beforeExit", (code) => {
  say("beforeExit", code);
  if (ends++ === 0) setTimeout(say, 5, "more");
  else process.exit(3);
});
process.on("exit", (code) => {
  say("exit", code, process.exitCode);
  process.exitCode = 5;
  setTimeout(say, 1, "must not run");
});
process.on("unhandledRejection", (error) => say("unhandled", error.message));
say("after", Object.getPrototypeOf(process) === parent, parent.constructor.name);
try { delete process.exitCode; } catch (error) { say(error.message); }
process.on("uncaughtException", (error, origin) => say("caught", error.message, origin));
say(process.argv.length, typeof process.env.PATH, process.env.NOT_THERE, process.uptime() > 0);
const start = process.hrtime();
say(process.hrtime(start)[0], typeof process.hrtime.bigint());
say(process.stdout.fd, process.stdout.isTTY, process.stdout.writable, process.stderr.fd, process.stdin.fd);
console.log("between");
process.stdout.write("written\\n", () => say("told"));
process.nextTick(say, "tick");
Promise.resolve().then(() => say("job"));
setTimeout(() => { throw new Error("late"); }, 100);
setTimeout(say, 120, "after the error");
setTimeout(() => {
  Promise.resolve().then(() => say("job of a timer"));
  process.nextTick(() => { say("tick of a timer"); throw new Error("in a tick"); });
  Promise.reject(new Error("rejected"));
}, 70);
process.env.COUNT = 1;
process.stdout.write(new TextEncoder().encode(typeof process.env.COUNT + " as bytes\\n"));
process.stderr.write("to stderr\\n");
// A command cannot signal: this says so, and Node does nothing.
try { process.kill(process.pid, 0); } catch ({ message }) { process.stderr.write(message + "\\n"); }
let input = "";
process.stdin.setEncoding("utf8").on("data", (part) => { input += part; }).on("close", () => say("closed"));
process.stdin.on("end", () => say("read", JSON.stringify(input)));
await new Promise((resolve) => setTimeout(resolve, 150));
say("last of the script");
`;

describe("#9626 a WASI command", () => {
  it("has the `process` of Node", async () => {
    const { wasi, node } = await runOnWasiAndNode(PROGRAM, { input: "héllo\nworld\n" });
    expect(node.lines).toContain("exit 3 3");
    expect(node.lines).toContain("before process");
    expect(node.lines).toContain("after true process");
    expect(node.lines).toContain("Cannot delete property 'exitCode' of #<process>");
    expect(wasi.lines).toEqual(node.lines);
    expect([wasi.code, wasi.errors]).toEqual([5, "to stderr\njs2 does not provide process.kill\n"]);
  }, 900_000);
});
