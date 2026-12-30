// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

const factory = `
const letter = String.raw\`[a-z]\`;
const pattern = \`(\${letter}+)\\\\d\`;
function make(flags) { return new RegExp(pattern, flags); }
`;

describe("#10386 computed RegExp factories", () => {
  it("uses a direct matcher on the predicted pair and the ordinary compiler for different flags", async () => {
    const spy = vi.spyOn(emitter, "emitBinary");
    try {
      const result = await compileAfterRpc(
        factory +
          `
        const a = make("g"), b = make("g"), other = make("y");
        if (a === b || !a.test("!a1") || a.lastIndex !== 3 || b.lastIndex !== 0 || other.test("!a1")) throw 1;
        if (!b.test("b2")) throw 2;`,
        runnerOptions(),
      );
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const mod = structuredClone(lastEmitted(spy));
      if (!mod) throw new Error("Missing Wasm emission");
      for (const name of ["__regex_search_0", "__rx_scanGroups"]) {
        const fn = mod.functions.find((fn) => fn.name === name);
        if (!fn) throw new Error("Missing " + name);
        fn.body.unshift(...counter(mod, name));
      }
      const wasm = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
      const { exports } = new WebAssembly.Instance(wasm);
      (exports.__module_init as () => void)();
      expect((exports.__regex_search_0 as WebAssembly.Global).value).toBe(2);
      expect((exports.__rx_scanGroups as WebAssembly.Global).value).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend + " checks the actual constructor across a computed write to a live global alias", async () => {
      await agreesWithNode(
        factory +
          `
        var alias = globalThis, key = "Reg" + "Exp", original = RegExp;
        var out = String(make("g").test("a1"));
        function Replacement(p, flags) { this.kind = p + flags; }
        alias[key] = Replacement;
        out += ":" + make("g").kind;
        alias[key] = null;
        try { make("g"); } catch (e) { out += ":" + e.name; }
        alias.RegExp = original;
        var visits = 0;
        function switchFlags() {
          visits++;
          alias[key] = alias[key] === original ? Replacement : original;
          return "g";
        }
        function changing() { return new RegExp(pattern, switchFlags()); }
        out += ":" + changing().test("a1") + ":" + visits;
        out += ":" + changing().kind + ":" + visits;
        out += ":" + make("g").test("a1");`,
        true,
        { ...runnerOptions(), ...laneOptions(backend) },
        freshRealmOut,
      );
    });

    it(backend + " preserves fresh wrappers, effects, replacement and the lastIndex descriptor", async () => {
      await agreesWithNode(
        factory +
          `
        var out = "";
        var re = make("g");
        out += "!ab1?c2".replace(re, "<$1>") + re.lastIndex;
        out += re.exec("a1b2")[1] + re.lastIndex;
        out += re.exec("a1b2")[1] + re.lastIndex;
        out += re.test("a1b2") + ":" + re.lastIndex;
        var fresh = make("g");
        fresh.exec = function (s) { out += s; return null; };
        out += fresh.test("a2");
        var sticky = make({ toString() { out += "f"; return "y"; } });
        sticky.lastIndex = 1;
        out += sticky.test("!a2") + ":" + sticky.lastIndex;
        try { make("gg"); } catch (e) { out += e.name; }
        Object.defineProperty(re, "lastIndex", { writable: false });
        try { re.test("a1"); } catch (e) { out += e.name; }
        try { re.exec("!"); } catch (e) { out += e.name; }
        try { "a1".replace(re, ""); } catch (e) { out += e.name; }
        var changed = make("g");
        changed.lastIndex = { valueOf() {
          out += "v"; Object.defineProperty(changed, "lastIndex", { writable: false }); return 0;
        }};
        try { changed.test("a2"); } catch (e) { out += e.name; }
        var growing = make("g");
        for (var i = 0; i < 80; i++) growing["p" + i] = i;
        out += growing.test("abc4") + ":" + growing.lastIndex + ":" + growing.p73;
        var old = String.raw;
        String.raw = function () { out += "tag"; return "x"; };
        const fromTag = String.raw\`y\`;
        String.raw = old;
        out += new RegExp(fromTag).test("x");
        function shadow(RegExp) { return new RegExp(pattern, "g"); }
        out += shadow(function (p, flags) { this.kind = p + flags; }).kind;
        `,
        true,
        { ...runnerOptions(), ...laneOptions(backend) },
        freshRealmOut,
      );
    });

    it(backend + " keeps single spans, joins several and clears captures between replacements", async () => {
      await agreesWithNode(
        `
        var out = "";
        var cut = /[ab]+/g;
        for (var raw of ["", "abc", "cab", "abba", "aLba", "aLbMcba", "cbaDbEabF", "none"]) {
          var text = ("<" + raw + ">").slice(1, -1);
          var clean = text.replace(cut, "");
          out += clean + ":" + clean.length + ":" + cut.lastIndex + ":" + text + ";";
        }
        out += "abc".replace(/(?:)/g, "");
        out += "aazbb".replace(/a*/g, "") + "abcd".replace(/b/, "");
        out += "aaba".replace(/(a)|(b)/g, "<$1$2>");
        out += "aba".replace(/(a)?b?/g, "$1");
        out += "aba".replace(/(?<a>a)|(?<b>b)/g, "($<a>,$<b>)");
        out += "aa".replace(/a/g, "012345678901234567890123456789");
        out += "axb".replace(/x/g, function () { return ""; });`,
        true,
        { ...runnerOptions(), ...laneOptions(backend) },
        freshRealmOut,
      );
    });
  }
});
