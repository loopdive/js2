// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8360) JSON.rawJSON, JSON.isRawJSON and JSON.stringify of a raw JSON object on the Prepared path, against node.
import { afterAll, describe, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterAll(yieldToRpc);

const ATTEMPT = `var out = "";
  function add(value) { out += value + "|"; }
  function attempt(run) { try { add(run()); } catch (e) { add(e.name + (e instanceof SyntaxError)); } }`;

const PROGRAMS: Readonly<Record<string, string>> = {
  "the texts rawJSON takes and refuses": `
    ["", "\\t1", "1\\n", "1\\r", " 1", "1 ", "[]", "{}", "[", "1]", "nope", "01", "1.5e3", '"a\\\\n"', '"a', "-", "null", "true"]
      .forEach(function (text) { attempt(function () { return JSON.rawJSON(text).rawJSON; }); });`,
  "ToString of the argument": `
    [undefined, null, 7, {}, [], [5], { toString: function () { return "7"; } }, { toString: function () { throw new TypeError(); } }]
      .forEach(function (value) { attempt(function () { return JSON.rawJSON(value).rawJSON; }); });
    attempt(function () { return JSON.rawJSON(Symbol("1")); });`,
  "the object is frozen and has no prototype": `
    var raw = JSON.rawJSON("12");
    add(Object.isFrozen(raw)); add(Object.isExtensible(raw)); add(Object.getPrototypeOf(raw) === null);
    add(Object.getOwnPropertyNames(raw).join());
    var d = Object.getOwnPropertyDescriptor(raw, "rawJSON");
    add(d.value); add(d.writable); add(d.enumerable); add(d.configurable);
    raw.z = 1; add(raw.z); add(delete raw.rawJSON); for (var key in raw) add(key);
    attempt(function () { "use strict"; raw.rawJSON = 1; });
    attempt(function () { "use strict"; raw.z = 1; });`,
  "isRawJSON knows only what rawJSON made": `
    var of = JSON.rawJSON, is = JSON.isRawJSON;
    add(is(of("true"))); add(is({ rawJSON: "1" })); add(is()); add(is("1")); add(is([])); add(is(null)); add(is(add));
    add(is([1].values())); add(is(new Map()));`,
  "isRawJSON in a program without rawJSON": `add(JSON.isRawJSON({ a: 1 })); add(JSON.isRawJSON());`,
  "stringify writes the text as it is": `
    var nested = [JSON.rawJSON("1"), 2, { x: 3 }, { rawJSON: "4" }];
    nested[2].x = JSON.rawJSON('"q"');
    add(JSON.stringify(nested)); add(JSON.stringify(JSON.rawJSON("9007199254740993")));
    var o = {}; o.toJSON = function () { return JSON.rawJSON("9e1000"); };
    add(JSON.stringify(o));`,
};

describe("#8360 raw JSON", { timeout: 200_000 }, () => {
  for (const [name, program] of Object.entries(PROGRAMS))
    it(name, async () => {
      await agreesWithNode(`${ATTEMPT}\n${program}\nout;`, true, runnerOptions());
    });

  // JSON.stringify looks for a raw object only where the source spells `rawJSON`; no other program can make one.
  it("aborts at a call of rawJSON by a name the source does not spell", async () => {
    await abortsAtRunTime(
      `var key = "raw" + "JSON"; JSON.stringify([JSON[key]("1")]);`,
      runnerOptions(),
      "call through a value of a built-in the realm cannot call",
    );
  });
});
