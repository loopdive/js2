// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("resumes computed method and accessor names without repeating key conversion", async () => {
  await agreesWithNode(
    `
var events = "", published = null;
var key = { toString: function () { events += "k"; return "item"; } };
function* build() {
  published = {
    [yield 1]() { return 7; },
    get [yield 2]() { return 8; },
    set [yield 3](v) { events += v; }
  };
}
var iter = build();
var out = "" + iter.next().value + iter.next(key).value + events;
out += "|" + iter.next("prop").value + "|" + (published === null);
out += "|" + iter.next("prop").done + "|" + published.item.name + "|" + published.item();
var desc = Object.getOwnPropertyDescriptor(published, "prop");
out += "|" + desc.get.name + "|" + desc.set.name + "|" + published.prop;
published.prop = 9;
out += "|" + events;
`,
    true,
    runnerOptions(),
  );
}, 180000);

it("uses the resumed value as a generator method key in an assigned literal", async () => {
  await agreesWithNode(
    `
var obj = null;
var iter = (function* () { obj = { *[yield 1]() {} }; })();
var out = "" + iter.next().value + "|" + (obj === null);
out += "|" + iter.next("method").done + "|" + obj.method.name;
`,
    true,
    runnerOptions(),
  );
}, 180000);
