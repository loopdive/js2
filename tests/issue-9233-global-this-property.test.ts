// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9233 — the global object holds itself as its property `globalThis` (§19.1.1).
import { describe, expect, it } from "vitest";
import { agreesWithNode, runnerOptions, scriptRealmOut } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;

describe("#9233 globalThis as a property of the global object", () => {
  it.each(
    Object.entries({
      "its descriptor": `var d = Object.getOwnPropertyDescriptor(this, "globalThis");
out += [d.value === this, d.writable, d.enumerable, d.configurable].join();`,
      "`in`, `hasOwnProperty` and a read through a name the program gives the object": `var g = this;
out += ["globalThis" in this, Object.prototype.hasOwnProperty.call(this, "globalThis"), g.globalThis === g].join();`,
      "a replaced one": `var g = this; Object.defineProperty(g, "globalThis", { value: 5 });
out += Object.getOwnPropertyDescriptor(g, "globalThis").value;`,
      "a write, which the bare name reads": `this.globalThis = 7; out += globalThis;`,
      "no enumerable key": `var seen = false; for (var k in this) if (k === "globalThis") seen = true; out += seen;`,
    }),
  )("%s", (_label, body) => agreesWithNode(`var out = "";\n${body}`, true, runnerOptions(), scriptRealmOut), SLOW);
});
