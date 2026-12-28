// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10252) A function that stands for one of the page's answers the text of a built-in, and the module doesn't hold the
// source of the compiler's own code for a page.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { build, run, type Target } from "./helpers/web-page.js";

const PROGRAM = `
const own = (a) => a + 1;
export function texts() {
  const element = document.createElement("div");
  return [element.appendChild, element.constructor, own].map(String).join("|");
}`;
const NATIVE = "function () { [native code] }";

it.each<Target>(["standalone", "linear"])("functions of the page have the text of a built-in (%s)", async (target) => {
  const result = await build(PROGRAM, target, { fileName: "main.js" });
  expect(run(result).api.texts!()).toBe([NATIVE, NATIVE, "(a) => a + 1"].join("|"));
  const held = Buffer.from(result.binary).toString("latin1").replaceAll("\0", "");
  expect(held.includes("class PageObject")).toBe(false);
});

it.each(["__js2b_own.js", "C:\\code\\__js2b_own.js"])(
  "a program cannot name its own file like one of the page's (%s)",
  async (fileName) => {
    const { success, errors } = await compile("export const one = () => 1;", { fileName });
    expect(success).toBe(false);
    expect(errors[0]!.message).toContain("names with '__js2b_'");
  },
);
