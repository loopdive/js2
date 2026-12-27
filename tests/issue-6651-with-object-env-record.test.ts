// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #6651 — `with` over an object: which traps of a Proxy a read and a write run and in which order
// (ECMA-262 §9.1.1.2), and that an error of a getter of `Symbol.unscopables` comes through.
import { describe, expect, it } from "vitest";
import { runPreparedScript } from "./helpers/prepared-script-run.js";

/** The function body answers `text` in js2, and in Node unless `inNode` says what Node answers against the standard. `with` needs a script, whose only answer is that it throws. */
async function expectText(body: string, text: string, inNode = text): Promise<void> {
  expect(new Function(body)()).toBe(inNode);
  const script = `function test() { ${body} } if (test() !== ${JSON.stringify(text)}) throw "wrong";`;
  expect(await runPreparedScript(script, "with.js", { skipSemanticDiagnostics: true })).toBe("returned");
}

const PROXY_ENV = `
  var log = [];
  var env = { p: 0 };
  var proxy = new Proxy(env, {
    has: function (t, k) { log.push("has:" + String(k)); return Reflect.has(t, k); },
    get: function (t, k, r) { log.push("get:" + String(k)); return Reflect.get(t, k, r); },
    set: function (t, k, v, r) { log.push("set:" + String(k)); return Reflect.set(t, k, v, r); },
  });
`;

describe("#6651 W1 — with / Object Environment Record", () => {
  it("a read asks the object twice for the name and once for what is unscopable (§9.1.1.2.1, §9.1.1.2.6)", async () => {
    await expectText(
      `${PROXY_ENV} with (proxy) { p; } return log.join();`,
      "has:p,get:Symbol(Symbol.unscopables),has:p,get:p",
      "has:p,get:Symbol(Symbol.unscopables),get:p",
    );
  });

  it("a write asks the object again before it sets (§9.1.1.2.5 step 2)", async () => {
    await expectText(
      `${PROXY_ENV} with (proxy) { p = 1; } return log.slice(0, 4).join();`,
      "has:p,get:Symbol(Symbol.unscopables),has:p,set:p",
      "has:p,get:Symbol(Symbol.unscopables),set:p",
    );
  });

  it("a strict write to a binding deleted mid-evaluation throws ReferenceError (§9.1.1.2.5 step 3)", async () => {
    await expectText(
      `
      var env = Object.create(new Int32Array(10));
      Object.defineProperty(env, "NaN", { configurable: true, value: 100 });
      var thrown = "none";
      with (env) {
        try {
          (function () { "use strict"; NaN = (delete env.NaN, 0); })();
        } catch (e) { thrown = e.constructor.name; }
      }
      return thrown;
    `,
      "ReferenceError",
      "TypeError",
    );
  });

  it("a sloppy write to a binding deleted mid-evaluation does NOT throw (§9.1.1.2.5 step 3)", async () => {
    await expectText(
      `
      var env = Object.create(new Int32Array(10));
      Object.defineProperty(env, "NaN", { configurable: true, value: 100 });
      var thrown = "none";
      with (env) {
        try { NaN = (delete env.NaN, 0); } catch (e) { thrown = e.constructor.name; }
      }
      return thrown;
    `,
      "none",
    );
  });

  it("a throwing @@unscopables getter installed via defineProperty propagates (§9.1.1.2.1 step 5)", async () => {
    await expectText(
      `
      var env = { x: 86 };
      Object.defineProperty(env, Symbol.unscopables, {
        get: function () { throw new RangeError("unscopables"); },
      });
      var caught = "none";
      with (env) {
        try { x; } catch (e) { caught = e.message; }
      }
      return caught;
    `,
      "unscopables",
    );
  });

  it("a throwing @@unscopables BLOCKLIST getter propagates (§9.1.1.2.1 step 5.a)", async () => {
    await expectText(
      `
      var env = { x: 86 };
      var blocklist = {};
      Object.defineProperty(blocklist, "x", { get: function () { throw new RangeError("blocklist"); } });
      Object.defineProperty(env, Symbol.unscopables, { value: blocklist });
      var caught = "none";
      with (env) {
        try { x; } catch (e) { caught = e.message; }
      }
      return caught;
    `,
      "blocklist",
    );
  });
});
