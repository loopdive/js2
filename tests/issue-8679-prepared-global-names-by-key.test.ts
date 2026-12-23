// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8679 — a built-in the source names beside the global object (`write(globalThis, "Map", 5)`) is a property of that
// object, and once code may write it, a bare `Map` reads the property. A write the front end cannot tie to a name
// aborts, so no bare name answers a replaced built-in.
import { describe, expect, it } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  runnerOptions,
  scriptRealmOut,
} from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const HELPERS = `var out = "";
function own(o, k) { return Object.getOwnPropertyDescriptor(o, k); }
function set(o, k, v) { o[k] = v; }
function drop(o, k) { return delete o[k]; }
function thrown(f) { try { f(); return "none"; } catch (e) { return e.name; } }
`;
const agrees = (body: string) => agreesWithNode(HELPERS + body, true, runnerOptions(), scriptRealmOut);

describe("#8679 the global object's built-ins by a spelled key", () => {
  it(
    "holds the attributes and the value of each name",
    () =>
      agrees(
        ["Map", "Error", "TypeError", "Math", "Reflect", "Symbol", "JSON", "Function"]
          .map(
            (name) => `var d = own(this, "${name}");
out += [d.value === ${name}, d.writable, d.enumerable, d.configurable, "${name}" in this] + ";";`,
          )
          .join("\n"),
      ),
    SLOW,
  );

  it.each(["Map", "JSON", "Function"])(
    "reads a replaced and a deleted %s from the object",
    (name) =>
      agrees(`var saved = ${name};
set(this, "${name}", 5); out += typeof ${name} + ${name};
set(this, "${name}", saved); out += ${name} === saved;
out += drop(this, "${name}") + typeof ${name} + own(this, "${name}") + thrown(function () { ${name}; });`),
    SLOW,
  );

  it(
    "calls and constructs a replacement",
    () =>
      agrees(`set(globalThis, "Date", function () { this.at = 7; }); out += new Date().at;
set(globalThis, "Math", { max: function () { return 9; } }); out += Math.max(1, 2);`),
    SLOW,
  );

  it(
    "reads and calls an unreplaced built-in the program may write",
    () =>
      agrees(`out += own(this, "Array").value === Array; out += Array.isArray([]) + ([] instanceof Array);
out += own(this, "String").value(5) + String(6);`),
    SLOW,
  );

  it(
    "aborts for a write by a name it does not see beside the object",
    async () => {
      const source = `${HELPERS}var g = globalThis; set(g, "JSON", 5); out = typeof JSON;`;
      expect(await abortsAtRunTime(source, runnerOptions(), undefined, freshRealmOut)).toContain(
        "unmodelled:%GlobalObject%",
      );
    },
    SLOW,
  );
});
