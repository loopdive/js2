// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9030 — the `var`s of a Script whose global object escapes are read and written through the entries that hold them.
// The rows change the variables in every way that a program has, by name and through the object, and compare with node.
import { describe, expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { mainRealmOut } from "./helpers/node-out.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

// `take(this)` lets the global object escape, so each `var` is a property that unknown code can reach.
const PRELUDE = `var out = "";
var self, count = 1, list = [1, 2], text = "t", empty;
function take(o) { self = o; }
take(this);
function put(v) { out += String(v) + ";"; }
function attempt(f) { try { put(f()); } catch (e) { put(e instanceof TypeError ? "TypeError" : e); } }
function read() { return count; }
function add(n) { count = count + n; return count; }
function key(name) { return self[name]; }
function store(name, v) { self[name] = v; }
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "reads and writes by name and through the object meet",
    `put(add(2)); put(key("count")); store("count", "x"); put(read()); put(add(1)); put(empty); store("empty", null); put(empty);
list[0] = 5; put(key("list")[0]); store("list", { 0: 9 }); put(list[0]); text += "u"; put(key("text"));`,
  ],
  [
    "compound assignments, updates and values with branches",
    `count += 4; put(count); put(count++); put(--count); count = count > 3 ? count * 2 : text; put(count);
count = (text = "v") + (count = 1) + count; put(count); put(text); count = add((count = 2)) + count; put(count);
count ||= 5; put(count); empty ??= count; put(empty); empty &&= read() - 1; put(empty);
for (count = 0; count < 3; count++) out += count; put(count); [count, text] = [text, count]; put(count + text);
for (count in { a: 1, b: 2 }) out += count; put(key("count")); for (count of [7, 8]) out += count; put(key("count"));`,
  ],
  [
    "a variable that becomes read-only keeps its value, in sloppy and in strict code",
    `function strict(n) { "use strict"; count = n; return count; }
put(strict(6)); Object.defineProperty(self, "count", { writable: false }); put(add(1)); put(key("count")); put(count);
attempt(function () { return strict(8); }); attempt(function () { return count++; }); put(count = 12); put(count);
Object.defineProperty(self, "text", { writable: false }); text = "w"; put(text);
attempt(function () { "use strict"; text += "z"; }); put(text); `,
  ],
  [
    "a variable can neither go away nor become an accessor",
    `put(delete self.count); put(read()); attempt(function () { "use strict"; return delete self.count; });
attempt(function () { return Object.defineProperty(self, "count", { get: function () { return 9; } }) === self; });
put(read()); Object.defineProperty(self, "count", { value: 20 }); put(read()); put(add(1));
var d = Object.getOwnPropertyDescriptor(self, "count"); put([d.value, d.writable, d.enumerable, d.configurable]);`,
  ],
  [
    "many properties beside them, an own name of a function and a parameter of the same name",
    `for (var i = 0; i < 300; i++) store("k" + i, i); put(read()); put(add(i)); put(key("k299"));
function shadow(count) { count = count + 1; return count + read(); } put(shadow(1)); put(count);
function local() { var text = "l"; text += "m"; return text; } put(local() + text);
add.count = 3; put(add.count + count);`,
  ],
  [
    "generators and exceptions between the read and the write",
    `function* steps() { count = count + (yield count); count = yield read(); }
var it = steps(); put(it.next().value); count = 50; put(it.next(3).value); it.next("end"); put(count);
attempt(function () { count = (function () { throw "stop"; })(); }); put(count);
try { count = 1; throw count; } catch (e) { count += e; } finally { count *= 5; } put(count);`,
  ],
];

const optionsOf = (backend: "wasmgc" | "linear") => ({ ...runnerOptions(), ...laneOptions(backend) });

describe.each(["wasmgc", "linear"] as const)("#9030 variables of the global object on %s", (backend) => {
  it.each(ROWS)(
    "%s",
    async (_, source) => {
      await agreesWithNode(PRELUDE + source, true, optionsOf(backend), mainRealmOut);
    },
    SLOW,
  );
});

describe("#9030 the code of an access", () => {
  it(
    "asks the entry and does not search the object",
    async () => {
      const result = await compileAfterRpc(PRELUDE + "add(1);", { ...runnerOptions(), emitWat: true });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const names = watFunctionNames(result.wat!);
      const body = watFunction(result.wat!, names.find((candidate) => /\badd\b/.test(candidate))!);
      const calls = [...body.matchAll(/\bcall (\d+)/g)].map((call) => names[Number(call[1])]!);
      expect(calls).toContain("__write_global_variable");
      expect(calls.filter((called) => /js\.object\.[gs]et/.test(called))).toEqual([]);
    },
    SLOW,
  );
});
