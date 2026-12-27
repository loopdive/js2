// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6624: `Object.isExtensible` of a class, an instance and a function of another file.

import { expect, it } from "vitest";
import { answersOfTwoFiles } from "./helpers/two-files.js";

const PROVIDER = `
  export class PD {
    static compare(a, b) { return 0; }
    m() { return 1; }
  }
  export const NS = Object.freeze({ __proto__: null, PD: PD });`;

const OWN_CLASS = `(function () {
  class Local { m() { return 1; } }
  function identity(x) { return x; }
  return identity(Local);
})()`;

it("#6624 classes, instances, functions and object literals are extensible", async () => {
  const values = ["NS.PD", "new NS.PD()", "NS.PD.compare", "{}", OWN_CLASS];
  const questions = values.map((value) => `Object.isExtensible(${value})`);
  expect(await answersOfTwoFiles(PROVIDER, "NS", "", questions)).toEqual(values.map(() => "true"));
});
