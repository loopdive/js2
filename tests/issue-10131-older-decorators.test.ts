// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10131) A decorator written for TypeScript's `experimentalDecorators` is an error where its declared types say so.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const messages = async (source: string, fileName = "program.ts") => {
  const { errors } = await compile(source, { fileName, target: "standalone" });
  return errors.filter(({ severity }) => severity === "error").map(({ line, message }) => `${line}: ${message}`);
};

const OLDER: readonly (readonly [string, string, string])[] = [
  [
    "a method decorator with a descriptor",
    "function d(target: any, key: string, descriptor: PropertyDescriptor) {}\nclass C { @d m() {} }",
    "2: `@d` is written for TypeScript's older decorators (`experimentalDecorators`): it takes the name of a property",
  ],
  [
    "a property decorator from a factory",
    "const d = (size: number) => (target: object, key: string | symbol) => {};\nclass C {\n  @d(1) p = 1;\n}",
    "3: `@d(1)` is written",
  ],
  [
    "one that a factory returns from its body",
    "function d(size: number) { return function (target: object, key: PropertyKey) {}; }\nclass C { @d(1) p = 1; }",
    "2: `@d(1)` is written",
  ],
  [
    "one that a factory declares",
    "declare function d(): PropertyDecorator;\nclass C { @d() p = 1; }",
    "2: `@d()` is written",
  ],
  ["one of the library's type", "declare const d: MethodDecorator;\nclass C { @d m() {} }", "2: `@d` is written"],
  ["an optional name", "function d(target: any, key?: string) {}\nclass C { @d m() {} }", "2: `@d` is written"],
  ["a key of the class", "function d<T>(target: T, key: keyof T) {}\nclass C { @d m() {} }", "2: `@d` is written"],
  ["a third argument", "function d(a: any, b: any, c: any) {}\nclass C { @d m() {} }", "it takes a third argument"],
  ["a decorator of a parameter", "function d(...a: any[]) {}\nclass C { m(@d x: any) {} }", "it decorates a parameter"],
];

const STANDARD: readonly (readonly [string, string])[] = [
  ["a standard one", "function d(value: Function, context: ClassMethodDecoratorContext) {}\nclass C { @d m() {} }"],
  ["one with optional arguments", "function d(value: any, context: any, extra?: string) {}\nclass C { @d m() {} }"],
  [
    "one for both kinds",
    "function d(value: any, context: DecoratorContext): void;\nfunction d(target: any, key: string): void;\n" +
      "function d(a: any, b: any) {}\nclass C { @d f = 1; }",
  ],
  ["one with a value alone", "function d(target: Function) { (target as any).seen = 1; }\n@d class C {}"],
];

describe("#10131 — TypeScript's older decorators", { timeout: 240_000 }, () => {
  it.each(OLDER)("refuses %s", async (_label, source, message) => {
    expect((await messages(source)).join("\n")).toContain(message);
  });

  it.each(STANDARD)("compiles %s", async (_label, source) => {
    expect(await messages(source)).toEqual([]);
  });

  it("does not judge JavaScript", async () => {
    expect(await messages("function d(a, b, c) {}\nclass C { @d m() {} }", "program.js")).toEqual([]);
  });
});
