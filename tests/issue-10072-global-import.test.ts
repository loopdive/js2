// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { HELD_GLOBALS } from "../src/ir/program/builtin-prototype-keys.js";
import { askedMemberKey, namesBesideGlobalObject } from "../src/ir/realm/global-names-by-key.js";
import { packagePrintsAsNode } from "./helpers/prepared-module-agreement.js";

const modules = {
  "origin.js": `const base = Function("return this")(); export default base;
    export {base as world}; export function make() { return globalThis; }`,
  "middle.js": 'export {world as obj, make} from "./origin.js";',
  "other.js": "const base = {Date: 47}; export default base;",
  "reader.js": `import renamed from "./origin.js";
    import {obj as root, make as get} from "./middle.js";
    import base from "./other.js";
    const copy = root;
    function shadow(renamed) { return renamed.Number; }
    export const values = [renamed.Symbol, root.Array, copy.String, get().Uint8Array, base.Date, shadow({Number: 23})];`,
};

describe("#10072 built-ins reached through an imported global object", () => {
  it("initializes readers of default, renamed and re-exported values as in Node", async () => {
    await packagePrintsAsNode({
      ...modules,
      "entry.mjs": `import {values} from "./reader.js";
        console.log(values[0] === Symbol, values[1] === Array, values[2] === String,
          values[3] === Uint8Array, values[4], values[5]);`,
    });
  });
  it("retains the right keys without mistaking a shadowing parameter or an unrelated import for a holder", () => {
    const { checker, sourceFiles } = analyzeMultiSource(modules, "reader.js", undefined, { allowJs: true });
    for (const files of [sourceFiles, [...sourceFiles].reverse()]) {
      const keys = namesBesideGlobalObject(checker, files, HELD_GLOBALS, askedMemberKey);
      expect([...keys].sort()).toEqual(["Array", "String", "Symbol", "Uint8Array"]);
      const selected = namesBesideGlobalObject(checker, files, new Set(["String", "Number"]), askedMemberKey);
      expect([...selected]).toEqual(["String"]);
    }
  });

  it("reaches fresh exports of an imported holder even when their reader is visited first", () => {
    const { checker, sourceFiles } = analyzeMultiSource(
      {
        "a.js": "export const root = globalThis;",
        "b.js": `import {root} from "./a.js";
          export const copied = root;
          export function getCopy() { return copied; }`,
        "c.js": `import {copied, getCopy} from "./b.js";
          export const values = [copied.Symbol, getCopy().Map];`,
      },
      "c.js",
      undefined,
      { allowJs: true },
    );
    for (const files of [sourceFiles, [...sourceFiles].reverse()]) {
      const keys = namesBesideGlobalObject(checker, files, HELD_GLOBALS, askedMemberKey);
      expect([...keys].sort()).toEqual(["Map", "Symbol"]);
    }
  });
});
