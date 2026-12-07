// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7842 (step 3 of #7838) — on the standalone Prepared path a class member may have a literal computed key, a class
// binding may be written (it is `let`-like), and an exported class (`export class`, `export default class`, a local
// `export { C }`) is presented as the carrier global of its binding's home, as #7833 presents a function's. What the
// step does not take stays refused at select, by name: the inner name binding, the TDZ, a nested class, a program of
// more than one source, and `export default C`.
import { describe, expect, it } from "vitest";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import {
  agreesWithNode,
  preparedOptions,
  refusal,
  runPrepared,
  yieldToRpc,
} from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;
// Semantic diagnostics off, as the test262 runner compiles.
const options = () => ({ ...preparedOptions(), skipSemanticDiagnostics: true });
const moduleOptions = () => ({ ...options(), fileName: "test.mjs" });

describe("#7842 — literal computed keys and written class bindings (Prepared path)", () => {
  it.each([
    [
      "string, number, separator, hex, exponent and template keys, their names and own-key order",
      `class C { ['a']() { return 1; } [1_000]() { return 2; } [0x10]() { return 4; } [1e1]() { return 9; }
  [\`t\`]() { return 6; } static ['s']() { return 3; } }
var c = new C();
out += c.a() + "," + c[1000]() + "," + c[16]() + "," + c[10]() + "," + c.t() + "," + C.s() + ",";
out += Object.getOwnPropertyNames(C.prototype).join("|") + "," + C.prototype[1000].name + "," + C.s.name;`,
    ],
    [
      "a computed `constructor` key: a method over the prototype's `constructor`, not the class's constructor",
      `class C { ['constructor']() { return "m"; } }
var d = Object.getOwnPropertyDescriptor(C.prototype, "constructor");
out += C.prototype.constructor() + "," + (C.prototype.constructor === C) + "," + d.enumerable + "," + typeof new C();`,
    ],
    [
      "an instance method keyed `prototype`: a property of the prototype object, not the class's `prototype`",
      `class C { ['prototype']() { return 3; } }
out += new C().prototype() + "," + C.prototype.hasOwnProperty("prototype") + "," + (C.prototype.prototype !== C.prototype);`,
    ],
    [
      "a duplicate literal key: the later definition wins",
      `class C { ['m']() { return 1; } m() { return 2; } ['m']() { return 3; } }
out += new C().m();`,
    ],
    [
      "a written binding: the class value until the write, an earlier reference still constructs",
      `class C { m() { return 7; } }
var old = C;
out += typeof C + ",";
C = 44;
out += C + "," + new old().m() + "," + (old.prototype.constructor === old);
class D {}
D = "d";
out += "," + D;`,
    ],
  ])(
    "runs %s as node does",
    async (_label, body) => {
      await agreesWithNode(`var out = "";\n${body}\n`, true, options());
    },
    SLOW,
  );

  // The class's `prototype` is non-configurable, so node throws at the definition; the define on a function object's own
  // properties does not check it, so the step refuses the key by name instead of defining it.
  it(
    "refuses a static method keyed `prototype` at select",
    async () => {
      const source = "class C { static ['prototype']() {} }\nnew C();\n";
      expect(() => new Function(source)()).toThrow(TypeError);
      expect(await refusal(source, options())).toContain("a static method keyed `prototype`");
    },
    SLOW,
  );
});

/** Each global export's value after the module-init, by name. */
async function exportedValues(source: string): Promise<Record<string, unknown>> {
  await yieldToRpc();
  const result = await compile(source, moduleOptions());
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const exports = instantiatePreparedArtifact(result).instance.exports;
  (exports.__module_init as (() => void) | undefined)?.();
  return Object.fromEntries(
    Object.entries(exports)
      .filter(([name, value]) => value instanceof WebAssembly.Global && !name.startsWith("__"))
      .map(([name, value]) => [name, (value as WebAssembly.Global).value]),
  );
}

describe("#7842 — exported classes as carrier globals (Prepared path)", () => {
  it(
    "exports `export class`, `export default class` (named and anonymous) and `export { C }` as their class values",
    async () => {
      // Each class export is the global its binding's home is: the same reference as a value read of the binding
      // (`aliasA`, `aliasE`), whose class `probe` identifies by its `name` and an instance method's result.
      const values = await exportedValues(`export class A { m() { return 1; } }
class E { k() { return 5; } }
export { E as F, E };
export var aliasA = A;
export var aliasE = E;
export var probe = 0;
if (true) probe = new A().m() * 10 + new E().k() * 1 + A.name.length * 100 + E.name.length * 1000;
`);
      expect(Object.keys(values).sort()).toEqual(["A", "E", "F", "aliasA", "aliasE", "probe"]);
      expect(values.probe).toBe(1115);
      expect(values.A).not.toBeNull();
      expect(values.A).toBe(values.aliasA);
      expect(values.E).toBe(values.aliasE);
      expect(values.F).toBe(values.aliasE);
      expect(values.A === values.E).toBe(false);
      const named = await exportedValues(
        "export default class G { m() { return 7; } }\nexport var alias = G;\nexport var probe = 0;\nprobe = new G().m() * 1 + G.name.length * 1;\n",
      );
      expect(named.probe).toBe(8);
      expect(named.default).not.toBeNull();
      expect(named.default).toBe(named.alias);
      // An anonymous default class has no binding any code of its one source can name (`*default*`), so neither `new`
      // nor a read reaches it in the program; a host cannot construct a WasmGC value. Its export is checked made.
      const anonymous = await exportedValues("export default class {}\nvar n = 0;\nn += 1;\n");
      expect(anonymous.default).not.toBeNull();
    },
    SLOW,
  );

  // A local `export { C }` names the top-level `var C`, not a nested class of the same name: that class takes no part.
  it(
    "does not take a nested class for the declaration an `export { … }` names",
    async () => {
      const values = await exportedValues("var C = 1;\nexport { C };\nfunction f() { class C {} }\nC += 1;\n");
      expect(values.C).toBe(2);
    },
    SLOW,
  );

  it(
    "runs an exported class's statement as node does, and shows a later write of its binding (a live binding)",
    async () => {
      const source = `var count = 0;
export class C { m() { return 7; } }
if (true) { count += 1; }
if (count !== 1 || new C().m() !== 7) throw 1;
`;
      expect(await runPrepared(source, moduleOptions())).toBe("returned");
      const written = await exportedValues(`export class C {}\nvar before = C;\nC = null;\n`);
      expect(written.C).toBeNull();
    },
    SLOW,
  );

  it.each([
    [
      "an exported class under --wit",
      "export class C { m() {} }\nvar n = 0;\nn += 1;\n",
      "is exported where its export is not its value",
    ],
    [
      "a class `export { C }` names under --wit",
      "class C {}\nexport { C };\nvar n = 0;\nn += 1;\n",
      "has no local binding",
    ],
  ])(
    "keeps refusing %s",
    async (_label, source, detail) => {
      expect(await refusal(source, { ...moduleOptions(), wit: true } as ReturnType<typeof moduleOptions>)).toContain(
        detail,
      );
    },
    SLOW,
  );

  // A type-only export exports no value (`exportedDeclarations`): the class gets no carrier global, and the specifier
  // keeps the refusal of an export with no planned value target.
  it.each([
    ["`export type { C }`", "class C { m() { return 1; } }\nexport type { C };\nexport var n = 0;\nn += 1;\n"],
    ["`export { type C }`", "class C { m() { return 1; } }\nexport { type C };\nexport var n = 0;\nn += 1;\n"],
  ])(
    "exports no value for %s",
    async (_label, source) => {
      expect(await refusal(source, { ...options(), fileName: "test.mts" })).toContain(
        "export C has no local binding the Prepared path plans",
      );
    },
    SLOW,
  );
});

describe("#7842 — what step 3 does not take is refused at select", () => {
  it.each([
    ["a computed key that runs code", "var k = 'm';\nclass C { [k]() {} }\nnew C();", "evaluates a computed key"],
    [
      "a class expression's inner name",
      "var D = class C { m() { return C.name; } };\nnew D().m();",
      "reads its inner name binding (`C.name`)",
    ],
    [
      "the class's name read in its body while the program writes its binding",
      "class C { m() { return C; } }\nvar c = new C();\nC = 1;\nc.m();",
      "reads its inner name binding (`return C;`)",
    ],
    [
      "a write of the class's name in its body",
      "class C { m() { C = 1; } }\nnew C().m();",
      "reads its inner name binding (`C = 1`)",
    ],
    ["a read before the class statement", "var c = new C();\nclass C { m() {} }", "its TDZ"],
    [
      "a class inside a function",
      "function f() { class C { m() {} } return new C(); }\nf();",
      "is declared inside a block or function",
    ],
  ])(
    "refuses %s",
    async (_label, source, detail) => {
      expect(await refusal(source, options())).toContain(detail);
    },
    SLOW,
  );

  it.each([
    ["`export default C`", "class C {}\nexport default C;\nvar n = 0;\nn += 1;\n", "export default C"],
    [
      "an exported class in a module that runs no statement",
      "export class C {}\n",
      "whose top level runs no statement",
    ],
  ])(
    "refuses %s",
    async (_label, source, detail) => {
      expect(await refusal(source, moduleOptions())).toContain(detail);
    },
    SLOW,
  );
});
