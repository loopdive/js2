// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

// #743 — what one caller inside a module passes says nothing about what a caller outside passes.
import { expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const SOURCE = `
  function ident(v) { return v; }
  function fromInside() { return ident("evidence").length; }
  export { ident, fromInside };
`;

it("a function called with a text inside takes a number from outside", async () => {
  const js2 = await js2Exports(SOURCE, { fileName: "pkg.mjs" });
  const node = nodeExports(SOURCE);
  expect(js2.fromInside!()).toBe(node.fromInside!());
  expect(js2.ident!(5)).toBe(node.ident!(5));
});
