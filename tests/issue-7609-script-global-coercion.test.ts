// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

afterEach(() => vi.restoreAllMocks());

const reassignment = `
  var globalReceiver = this;
  var toString = function () { if (this !== globalReceiver) throw 8; return "first"; };
  if (String(this) !== "first") throw 1;
  toString = function () { if (this !== globalReceiver) throw 8; return "next"; };
  if (String(this) !== "next") throw 2;
`;

it.each([
  ["String uses reassigned methods on the original receiver", reassignment],
  [
    "Number tries valueOf and then toString",
    `var order = "";
     var valueOf = function () { order += "v"; return {}; };
     var toString = function () { order += "s"; return "7"; };
     if (Number(this) !== 7 || order !== "vs") throw 1;`,
  ],
  [
    "String tries toString and then valueOf",
    `var order = "";
     var toString = function () { order += "s"; return {}; };
     var valueOf = function () { order += "v"; return 7; };
     if (String(this) !== "7" || order !== "sv") throw 1;`,
  ],
  [
    "a nearer declaration still shadows the Script property",
    `var toString = function () { return "global"; };
     function inner() { var toString = "inner"; toString = "still inner"; return toString; }
     if (inner() !== "still inner" || String(this) !== "global") throw 1;`,
  ],
  [
    "strict Script still uses its actual global receiver",
    `"use strict"; var toString = function () { return "strict"; };
     if (String(this) !== "strict") throw 1;`,
  ],
])("#7609 %s", async (_label, source) => {
  expect(() => runInNewContext(source)).not.toThrow();
  expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
});

it("#7609 exposes a wrong last value as a Wasm exception", async () => {
  const wrong = reassignment.replace('String(this) !== "next"', 'String(this) === "next"');
  expect(() => runInNewContext(wrong)).toThrow();
  expect(await runPreparedScript(wrong, "test.js", TEST262_SCRIPT)).toBe("threw");
});
