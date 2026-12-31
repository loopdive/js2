// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

// #8896 — programs that only the older compiler took.
import { expect, it } from "vitest";
import { compile, compileMulti } from "../src/index.js";
import { bothAnswers } from "./helpers/both-answers.js";
import { instantiateProject } from "./helpers/instantiate-project.js";

const answers = async (body: string): Promise<void> => {
  const { js2, node } = await bothAnswers(`export function test(): any { ${body} }`, "test");
  expect(js2).toEqual(node);
};

it.each([
  "const { length: a } = [1, 2, 3]; return a;",
  "const { length: a, 1: b } = [1, 2, 3]; return a * 10 + b;",
  "const { length: a } = [1, 2, 3].map((x) => x); return a;",
])("a pattern takes a property that is also the name of a global of a page: %s", answers);

it.each(["return typeof new Function;", "const F: any = new Function; return String(F()) + F.length + F.name;"])(
  "`new Function` without parentheses: %s",
  answers,
);

it("a program without an export starts a timer", async () => {
  let wake = 0;
  let woken = 0;
  const { binary, errors } = await compile("setTimeout(() => {}, 5);");
  expect(errors).toEqual([]);
  const { instance } = await WebAssembly.instantiate(binary as BufferSource, {
    env: { __monotonic_now: () => woken, __wake_after: (after: number) => (wake = after) },
  });
  expect(wake).toBe(5);
  woken = 5;
  (instance.exports.__js2b_resume as () => void)();
  expect(wake).toBe(Infinity);
});

it.each([
  ["its own names", "globalThis.a = 1; var b = 2;", "var b = 3; return globalThis.a * 10 + b;", 13],
  ["no names for others", "var b = 2; globalThis.a = b;", 'return typeof b === "undefined" ? globalThis.a : 0;', 2],
  [
    "strict code",
    "globalThis.a = (function () { return this === undefined; })() ? 1 : 0; // end",
    "return globalThis.a;",
    1,
  ],
])("a file imported only for its effects is a module: %s", async (_title, setup, body, answer) => {
  const files = { "./setup.js": setup, "./entry.js": `import "./setup.js"; export function test() { ${body} }` };
  const result = await compileMulti(files, "./entry.js", { allowJs: true });
  expect(result.errors).toEqual([]);
  const { instance } = await instantiateProject(result);
  expect((instance.exports.test as () => number)()).toBe(answer);
});
