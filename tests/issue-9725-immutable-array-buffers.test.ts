// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9725) Immutable ArrayBuffers and bytes modules on the strict Prepared entry. Node 25 has neither, so the rows state
// what the specification says.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "vitest";
import { readProgramFiles } from "../src/run/program-files.js";
import { typedModuleName, typedModuleSource } from "../src/shared/contracts/typed-module.js";
import { modulesAnswer } from "./helpers/prepared-module-agreement.js";
import { prints } from "./helpers/prepared-print-agreement.js";

const SETUP = `
function info(b) { return [b.immutable, b.byteLength, b.maxByteLength, b.resizable, b.detached].join(); }
function outcome(f) { try { return String(f()); } catch (e) { return e.constructor.name; } }
const source = new Uint8Array([3, 1, 2, 4]), b = source.buffer.transferToImmutable(), t = new Uint8Array(b), v = new DataView(b);`;

describe("#9725 an immutable ArrayBuffer", () => {
  const rows: Record<string, readonly [string, readonly string[]]> = {
    "holds the bytes of the buffer it was made from, which is detached": [
      `print(info(b)); print(t.join()); print(info(source.buffer));`,
      ["true,4,4,false,false", "3,1,2,4", "false,0,0,false,true"],
    ],
    "has the length asked for, and is never resizable": [
      `const r = new ArrayBuffer(2, { maxByteLength: 8 }); print(info(r.transferToImmutable(5)));
       print(outcome(() => b.resize(1)));`,
      ["true,5,5,false,false", "TypeError"],
    ],
    "is cut from a buffer that stays as it is": [
      `const a = new Uint8Array([1, 2, 3, 4]), cut = a.buffer.sliceToImmutable(-3, 3); a[1] = 9;
       print(info(cut)); print(new Uint8Array(cut).join()); print(info(a.buffer)); print(info(b.sliceToImmutable(1)));`,
      ["true,2,2,false,false", "2,3", "false,4,4,false,false", "true,3,3,false,false"],
    ],
    "is not cut from a buffer that shrank or went away meanwhile": [
      `const r = new ArrayBuffer(4, { maxByteLength: 8 });
       print(outcome(() => r.sliceToImmutable(0, { valueOf() { r.resize(1); return 3; } })));
       const d = new ArrayBuffer(4); print(outcome(() => d.sliceToImmutable({ valueOf() { d.transfer(); return 0; } })));`,
      ["RangeError", "TypeError"],
    ],
    "is not transferred, and its ordinary slice is mutable": [
      `for (const name of ["transfer", "transferToFixedLength", "transferToImmutable"]) print(outcome(() => b[name]()));
       print(info(b.slice(1)));`,
      ["TypeError", "TypeError", "TypeError", "false,3,3,false,false"],
    ],
    "refuses the write of an element before it converts the value": [
      `"use strict"; const asked = { valueOf() { print("asked"); return 1; } };
       (function () { "use strict"; for (const key of [0, 9, "-0", 1.5]) print(outcome(() => { t[key] = asked; })); })();
       t[0] = asked; t[0]++; print(t.join()); print(t[0] = 7); t.name = 1; print(t.name);`,
      ["TypeError", "TypeError", "TypeError", "TypeError", "3,1,2,4", "7", "1"],
    ],
    "refuses Reflect.set of every numeric key, whatever the receiver": [
      `const heir = Object.create(t);
       for (const key of [0, -1, "x"]) print([Reflect.set(t, key, 1), Reflect.set(t, key, 1, {}), Reflect.set({}, key, 1, t), Reflect.set(heir, key, 1)].join());
       print(t.join());`,
      ["false,false,false,false", "false,false,false,false", "true,true,true,true", "3,1,2,4"],
    ],
    "refuses the methods that write a view of it": [
      `for (const name of ["sort", "reverse", "fill", "copyWithin", "set", "setFromHex", "setFromBase64"])
         print(name + " " + outcome(() => t[name](name === "set" ? [] : "")));
       print(outcome(() => v.setInt8({ valueOf() { print("asked"); return 0; } }, 1)));
       for (const name of ["store", "add", "exchange"]) print(name + " " + outcome(() => Atomics[name](t, 0, 1)));
       print(outcome(() => Atomics.compareExchange(t, 0, 3, 1)));`,
      [
        ...["sort", "reverse", "fill", "copyWithin", "set", "setFromHex", "setFromBase64"].map((n) => `${n} TypeError`),
        "TypeError",
        ...["store", "add", "exchange"].map((n) => `${n} TypeError`),
        "TypeError",
      ],
    ],
    "is read as any other": [
      `print(v.getInt8(0) + Atomics.load(t, 3)); print(t.subarray(1, 3).join()); print(t.map((x) => x + 1).join());
       print(t.toSorted().join()); print(t.with(0, 7).join()); print(t.toHex()); print(t.subarray(1).buffer === b);`,
      ["7", "1,2", "4,2,3,5", "1,2,3,4", "7,1,2,4", "03010204", "true"],
    ],
    "is no result of a species or of `from`": [
      `const make = function (n) { return new Uint8Array(new ArrayBuffer(typeof n === "number" ? n : 1).transferToImmutable()); };
       class Own extends Uint8Array { static get [Symbol.species]() { return make; } }
       const own = new Own([1, 2, 3]);
       for (const name of ["map", "filter", "slice"]) print(name + " " + outcome(() => own[name]((x) => 1)));
       print(outcome(() => Uint8Array.from.call(make, [1]))); print(outcome(() => Uint8Array.of.call(make, 1)));`,
      ["map TypeError", "filter TypeError", "slice TypeError", "TypeError", "TypeError"],
    ],
    "describes its elements as constant": [
      `const d = Object.getOwnPropertyDescriptor(t, "0"); print([d.value, d.writable, d.enumerable, d.configurable].join());
       for (const change of [{ value: 3 }, {}, { writable: false, enumerable: true, configurable: false }, { value: 4 }, { writable: true }, { enumerable: false }, { configurable: true }, { get() {} }])
         print(Reflect.defineProperty(t, "0", change));
       print(Reflect.defineProperty(t, "9", {})); print(Object.isFrozen(t)); print(Object.isFrozen(Object.freeze(t)));`,
      [
        "3,false,true,false",
        "true",
        "true",
        "true",
        "false",
        "false",
        "false",
        "false",
        "false",
        "false",
        "false",
        "true",
      ],
    ],
  };
  for (const [name, [body, lines]] of Object.entries(rows))
    it(name, () => prints(`${SETUP}\n${body}`, [...lines]), 120_000);
});

describe("#9725 a bytes module", () => {
  const bytes = "\ufeff\u0000a\u00ff";
  const latin1 = Buffer.from(bytes, "utf8").toString("latin1");
  const file = { [typedModuleName("data.bin", "bytes")]: typedModuleSource("data.bin", latin1, "bytes") };

  it("is a Uint8Array of the file on an immutable buffer, one for every importer", () =>
    modulesAnswer(
      {
        "entry.mjs": `import data from "./data.bin" with { type: "bytes" }; import { seen } from "./other.mjs";
var out = [data instanceof Uint8Array, data.join("-"), data.buffer.immutable, data === seen].join();`,
        "other.mjs": `import data from "./data.bin" with { type: "bytes" }; export { data as seen };`,
        ...file,
      },
      `true,${[...Buffer.from(bytes, "utf8")].join("-")},true,true`,
    ));

  // CreateBytesModule makes the value of the intrinsics, whatever the program did to them before it runs the importer.
  const patches = `Uint8Array.fromBase64 = function () { throw 1; }; delete ArrayBuffer.prototype.transferToImmutable;
globalThis.Uint8Array = function () { throw 2; };`;
  const show = `var out = data.join("-") + data.buffer.immutable;`;
  const shown = `${[...Buffer.from(bytes, "utf8")].join("-")}true`;
  const patched: Record<string, Record<string, string>> = {
    "a module that runs before it": {
      "entry.mjs": `import "./patch.mjs"; import data from "./data.bin" with { type: "bytes" }; ${show}`,
    },
    "a module that waits": {
      "entry.mjs": `import "./patch.mjs"; import "./wait.mjs"; import data from "./data.bin" with { type: "bytes" }; ${show}`,
      "wait.mjs": "await 0;",
    },
    "a module that waits, by import()": {
      "entry.mjs": `import { data } from "./wait.mjs"; ${show}`,
      "wait.mjs": `import "./patch.mjs"; export const { default: data } = await import("./data.bin", { with: { type: "bytes" } });`,
    },
    "the importer itself, by import()": {
      "entry.mjs": `import "./patch.mjs"; const { default: data } = await import("./data.bin", { with: { type: "bytes" } }); ${show}`,
    },
  };
  for (const [name, files] of Object.entries(patched))
    it(`is made of the intrinsics, which it does not read after ${name}`, () =>
      modulesAnswer({ ...files, "patch.mjs": patches, ...file }, shown));

  it(
    "is imported deferred",
    () =>
      modulesAnswer(
        {
          "entry.mjs": `import defer * as ns from "./data.bin" with { type: "bytes" }; import data from "./data.bin" with { type: "bytes" };
import "./wait.mjs"; var out = String(ns.default === data);`,
          "wait.mjs": "await 0;",
          ...file,
        },
        "true",
      ),
    120_000,
  );

  it("is read from the disk byte for byte", async () => {
    const directory = mkdtempSync(join(tmpdir(), "bytes-modules-"));
    try {
      writeFileSync(join(directory, "d.bin"), Uint8Array.of(0xff, 0x80, 0));
      const entry = join(directory, "entry.mjs");
      writeFileSync(
        entry,
        `import d from "./d.bin" with { type: "bytes" }; export const out = d.join() + d.buffer.immutable;`,
      );
      const { linked } = readProgramFiles(entry, true);
      const files = Object.fromEntries(Object.entries(linked).map(([name, text]) => [name.replace("./", ""), text]));
      await modulesAnswer(files, "255,128,0true");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
