// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9808: `this` at the top of a file without `import` and `export` is the global object, also for the layouts of objects. */
import { runInNewContext } from "node:vm";
import { describe, it } from "vitest";
import { compile } from "../src/index.js";

/** Each throws when a value is lost. The constructor makes the compiler look for objects that can be structs. */
const SCRIPTS = {
  "a literal, read by its name": `this.o = { p: 1, g: function () {} }; if (o.p !== 1) throw 1;`,
  "a literal, read from this": `this.o = { p: 1 }; if (this.o.p !== 1) throw 1;`,
  "an array": `this.o = [1]; if (o[0] !== 1) throw 1;`,
  "an instance": `this.o = new C(); if (o.m !== 1 || this.o.m !== 1) throw 1;`,
  "from an arrow function": `var top = () => this; top().o = new C(); if (o.m !== 1) throw 1;`,
  "in a with statement": `this.o = { p: 1 }; function read() { with (o) { return p; } } if (read() !== 1) throw 1;`,
  "a var that this replaces": `var v = new C(); this.v = 7; if (v !== 7) throw 1;`,
  "a constructor that this replaces": `this.C = function () { this.m = 2; }; if (new C().m !== 2) throw 1;`,
};

describe("#9808 an object stored in this at the top of a script", () => {
  it.each(Object.entries(SCRIPTS))("%s", async (_title, body) => {
    const source = `function C() { this.m = 1; }\nnew C();\n${body}`;
    runInNewContext(source);
    const { binary, importObject } = await compile(source, { fileName: "script.js", ir: true });
    await WebAssembly.instantiate(binary as BufferSource, importObject ?? {});
  });
});
