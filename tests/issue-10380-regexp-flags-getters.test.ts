// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { comparedWithNode } from "./helpers/functions-that-run.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { BACKENDS, compiled, keepsText, runs } from "./helpers/whole-program.js";

describe("#10380 getters called by RegExp.prototype.flags", () => {
  it("revisits a read when another function supplies a new prototype", async () => {
    const source = `class R extends RegExp { read() { return super.flags; } }
      const r = new R("x");
      function install() {
        r.__proto__ = { __proto__: R.prototype, get ignoreCase() { ran(); return true; } };
      }
      r.read(); install(); r.read();`;
    expect(await comparedWithNode(source)).toEqual({ wrong: [], calls: 1 });
  });

  it("includes a flag getter defined under a computed key", async () => {
    const source = `class R extends RegExp { read() { return super.flags; } }
      class S extends R { get [["ignore", "Case"].join("")]() { ran(); return true; } }
      R.prototype.read.call(new S("x"));`;
    expect(await comparedWithNode(source)).toEqual({ wrong: [], calls: 1 });
  });

  it.each(["super.flags", 'super[["fl", "ags"].join("")]'])("reads %s on the instance", async (read) => {
    const source = `var seen = "";
      class R extends RegExp {
        get global() { seen += "g"; return this === r; }
        get sticky() { seen += "y"; return seen === "gy"; }
        read() { return ${read}; }
      }
      var r = new R("x", "i"), out = r.read() + ":" + seen;`;
    await agreesWithNode(source, true, runnerOptions());
  });

  it("keeps a throwing getter on the receiver of the borrowed flags getter", async () => {
    const source = `var read = Object.getOwnPropertyDescriptor(RegExp.prototype, "flags").get;
      class R {
        get multiline() { throw this; }
        get sticky() { out += "late"; }
      }
      var r = new R(), out = "";
      try { out += read.call(r); } catch (e) { out += e === r; }`;
    await agreesWithNode(source, true, runnerOptions());
  });

  it.each(BACKENDS)("%s keeps just the getters that flags can read", async (backend) => {
    const source = `class R extends RegExp {
        get dotAll() { return "observed"; }
        get other() { return "unrelated"; }
      }
      if (new R("x", "g").flags !== "gs") throw 1;`;
    const result = await compiled(source, backend);
    runs(result.binary);
    expect(keepsText(result, backend, "observed")).toBe(true);
    expect(keepsText(result, backend, "unrelated")).toBe(false);
  });
});
