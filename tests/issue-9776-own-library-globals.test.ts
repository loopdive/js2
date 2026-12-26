// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9776) A program that puts its own `performance` or timers on the global object: its own code gets those, and the
// web platform's classes keep the ones they started with. Node in a process of its own gives the expected answers.
import { execFileSync } from "node:child_process";
import { expect, it, vi } from "vitest";
import { answerOf } from "./helpers/child-compile.js";

vi.setConfig({ testTimeout: 200_000 });

const program = (body: string): string => `
let answers = "";
export function start() { (async () => { ${body} })().then((of) => { answers = JSON.stringify(of); }); return 0; }
export function answer() { return answers; }
`;
const inNode = (source: string): string =>
  execFileSync(process.execPath, ["--input-type=module"], {
    input: `${source}\nstart(); process.on("exit", () => process.stdout.write(answer()));`,
    encoding: "utf8",
  });

it.each([
  [
    "a clock",
    `globalThis.performance = { now: () => 5 };
    return [performance.now(), typeof new AbortController().signal, new Event("x").timeStamp === 5];`,
  ],
  [
    "a clock by a computed key, by a definition and by its member",
    `globalThis["performance"] = { now: () => 5 }; const first = new Event("x").timeStamp === 5;
    Object.defineProperty(globalThis, "performance", { value: { now: () => 6 }, configurable: true, writable: true });
    const second = new Event("x").timeStamp === 6; performance.now = () => 7;
    return [first, second, performance.now(), new Event("x").timeStamp === 7];`,
  ],
  [
    "timers that never fire",
    `const wait = setTimeout; const calls = [];
    globalThis.setTimeout = (run, delay) => { calls.push(delay); return 0; };
    globalThis.queueMicrotask = () => { calls.push("microtask"); };
    setTimeout(() => calls.push("fired"), 3); queueMicrotask(() => calls.push("ran"));
    const signal = AbortSignal.timeout(1); const other = new AbortController();
    await new Promise((resolve) => wait(resolve, 40));
    return [calls, signal.aborted, signal.reason.name, other.signal.aborted];`,
  ],
])("%s of the program's own", async (_, body) => {
  const source = program(body);
  const expected = inNode(source);
  expect(expected).not.toBe("");
  expect(await answerOf(source)).toBe(expected);
});
