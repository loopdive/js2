// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8759 — a program that names a realm library gives the same result with the library's text and with the compiled library.
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { decodeLibrary } from "../src/compiler/program-library.js";
import type { RealmLibrarySupply } from "../src/compiler/realm-library-supply.js";
import { setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { compile, compileMulti, type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { storedLibrary } from "./helpers/stored-library.js";

const TEXT = `
class Point { constructor(x) { this.x = x; } static origin() { return new Point(0); } }
const realm = globalThis;
Object.defineProperty(realm, "Temporal", { value: { Point }, writable: true, enumerable: false, configurable: true });
export {};
`;
const library = { name: "temporal", globals: ["Temporal"], members: [] };
const OPTIONS: Test262CompileOptions = { ...runnerOptions(), exceptionKindExport: true };

function start(binary: Uint8Array): void {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), {});
  (exports.__module_init as () => void)();
}

/** Each throws unless the library is there as the program expects. */
const PROGRAMS = {
  "reads the library": "if (new Temporal.Point(3).x + Temporal.Point.origin().x !== 3) throw 1;",
  "declares its name as a var":
    'var Temporal; if (typeof Temporal !== "object" || globalThis.Temporal !== Temporal) throw 1;',
  "writes its name": "Temporal = 5; if (globalThis.Temporal !== 5) throw 1;",
  "sees its functions as built-ins":
    "if (!/native code/.test(Function.prototype.toString.call(Temporal.Point))) throw 1;",
};

describe("a realm library, as text and compiled", { timeout: 120_000 }, () => {
  let supplies: Record<"source" | "compiled", RealmLibrarySupply>;
  beforeAll(async () => {
    setPreparedValidation(false);
    const stored = decodeLibrary(await storedLibrary(TEXT, "mjs"));
    supplies = {
      source: { library, kind: "source", text: TEXT },
      compiled: { library, kind: "compiled", load: () => stored },
    };
  }, 300_000);
  afterEach(() => new Promise((resolve) => setImmediate(resolve)));

  for (const form of ["source", "compiled"] as const) {
    for (const [what, source] of Object.entries(PROGRAMS))
      it(`${form}: a program ${what}`, async () => {
        const result = await compile(source, { ...OPTIONS, realmLibraries: [supplies[form]] });
        expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
        start(result.binary);
      });

    it(`${form}: a program of several modules reads the library, with the self-checks on`, async () => {
      setPreparedValidation(true);
      try {
        const files = {
          "test.js": 'import { x } from "./other.js"; if (x !== 3 || Temporal.Point.origin().x !== 0) throw 1;',
          "other.js": "export const x = new Temporal.Point(3).x;",
        };
        const modules = { ...OPTIONS, scriptGoal: false, moduleGoal: true, realmLibraries: [supplies[form]] };
        const result = await compileMulti(files, "test.js", modules);
        expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
        start(result.binary);
      } finally {
        setPreparedValidation(false);
      }
    });
  }
});
