// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9345 — what the npm packages' own tests need from the realm: a built-in read off the global object, an Array method
// called on a string, and the date strings of RFC 850 and of everyday English.
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);
const utcOut = (body: string): string =>
  execFileSync(process.execPath, ["-e", `${body}\nprocess.stdout.write(String(out));`], {
    env: { ...process.env, TZ: "UTC" },
  }).toString();

/** A store under a key no source spells: it could write any property of any object. */
const COMPUTED_STORE = `var stored = {}; function store(o, k, v) { o[k] = v; } store(stored, "k" + 1, 1);\n`;

describe("#9345: a built-in read off the global object", () => {
  it(
    "is the built-in, beside a store under any key",
    () =>
      agrees(`${COMPUTED_STORE}
var root = typeof globalThis === "object" && globalThis && globalThis.Object === Object && globalThis;
var S = typeof globalThis.Symbol === "function" ? globalThis.Symbol : undefined;
var M = globalThis.Map;
var out = [S === Symbol, new M([[1, 2]]).size, new globalThis.Map([[3, 4]]).get(3), typeof root.Date,
  globalThis.Object.keys({ a: 1, b: 2 }), globalThis["Array"].isArray([]), globalThis.Symbol.iterator === Symbol.iterator,
  [] instanceof globalThis.Array, globalThis.Math.max(1, 2), new globalThis.Error("x").message].join("|");`),
    SLOW,
  );

  it(
    "answers a call, an optional read and a pattern",
    () =>
      agrees(`${COMPUTED_STORE}
var { Map: M, Object: O } = globalThis;
var out = [globalThis.String(12) + globalThis.Number("3"), globalThis?.Object?.name, M === Map, O === Object].join("|");`),
    SLOW,
  );

  it(
    "is what the program wrote there",
    () =>
      agrees(`${COMPUTED_STORE}
var kept = globalThis.Set;
globalThis.Set = 5;
var out = [typeof kept, globalThis.Set, Set].join("|");`),
    SLOW,
  );

  it(
    "never answers for a key a store replaces behind the source's back",
    async () => {
      const source = `${COMPUTED_STORE}(function (g) { store(g, "M" + "ap", 0); })(globalThis); var out = globalThis.Map;`;
      expect(await abortsAtRunTime(source, runnerOptions(), undefined, freshRealmOut)).toContain(
        "unmodelled:%GlobalObject%",
      );
    },
    SLOW,
  );
});

describe("#9345: an Array method called on a string", () => {
  it(
    "reads its characters",
    () =>
      agrees(`function id(x) { return x; }
var text = id("abca"), slice = [].slice, { map: mapped } = Array.prototype;
var out = [Array.prototype.some.call(text, function (c) { return c === "b"; }),
  Array.prototype.map.call(text, function (c) { return c + c; }), slice.call(text, 1), [].slice.apply(text, [2]),
  mapped.call(text, function (c, i) { return i; }), (slice = []["concat"]).call(text).length, Array.prototype.indexOf.call(text, "c"),
  Array.prototype.lastIndexOf.call(text, "a"), Array.prototype.includes.call(text, "b"),
  Array.prototype.join.call(text, "-"), Array.prototype.filter.call(text, function (c) { return c > "a"; }),
  Array.prototype.every.call(text, function (c, i, o) { return typeof o === "object" && o[i] === c; }),
  Array.prototype.reduce.call(text, function (a, c) { return c + a; }, ""), Array.prototype.at.call(text, -2),
  Array.prototype.find.call(text, function (c) { return c > "b"; }), Array.prototype.flat.call(text),
  Array.prototype.concat.call(text, 1).length].join("|");`),
    SLOW,
  );

  it(
    "takes a String object as an argument list, and cannot write one",
    () =>
      agrees(`function count() { return arguments.length + arguments[1]; }
var word = Object("abc"), late, out = "";
late = [].slice;
out += late.call(word, 1);
out += count.apply(null, word);
try { Array.prototype.reverse.call("ab"); out += "none"; } catch (e) { out += e instanceof TypeError; }
try { Array.prototype.sort.call("ba"); out += "none"; } catch (e) { out += e instanceof TypeError; }`),
    SLOW,
  );
});

it(
  "#9345: dates with hyphens, whole names, the day first and short years",
  () =>
    agreesWithNode(
      `var texts = ["Wed, 24-Jun-2026 22:30:33 GMT", "Wednesday, 24-Jun-26 22:30:33 GMT", "24 June 2026", "24 Jun 2026 10:20",
  "June 24, 2026", "Jun 24 2026 10:20:30 GMT+0200", "Fri, 23-Dec-50 01:02:03 GMT", "Fri Dec 23 49", "24-Foo-2026",
  "Thu, 01 Jan 1970 00:00:00 GMT", "Wed 24 Jun 2026", "May 24 2026", "Foo 24 2026", "24 Jun, 2026",
  "Jun 24, 2026, 10:20 PM", "24 Jun 2026 10:20PM", "24 Jun 2026 10:20Z", "24 Jun 2026 10:20-0200",
  "24-Jun-2026 -08:00", "24 Jun 2026 +0200", "24 Jun 2026 GMT+0200", "24 Jun 2026 EST"];
var out = texts.map(function (t) { return new Date(t).getTime(); }).join("|");`,
      true,
      runnerOptions(),
      utcOut,
    ),
  SLOW,
);
