// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode, itCompletesAsNode } from "./helpers/answers-as-node.js";

describe("#6480 lib-scan memo is output-neutral", () => {
  itAnswersAsNode([
    [
      "shift-heavy body still compiles to a valid module, identically on repeat",
      `function mix(xs: any[], k: any): string {
  let acc = "start:";
  for (let i = 0; i < xs.length; i++) {
    const v = xs[i];
    if (typeof v === "number") acc += "n" + (v + 1);
    else if (typeof v === "string") acc += "s" + v;
    else if (typeof v === "boolean") acc += "b" + (v ? "T" : "F");
    else acc += "o";
  }
  try {
    if (k === undefined) throw new TypeError("no key");
    acc += "|k=" + k;
  } catch (e) {
    acc += "|caught";
  }
  return acc + "|end";
}
export function run(): string {
  return mix([1, "a", true, {}], "z") + ";" + mix([2], undefined);
}`,
      { run: [] },
    ],
  ]);
});

/** Each script throws when something is wrong. */
const SCRIPTS = {
  "second compile in the same process is byte-identical to the first": `var d = new Date();
var re = /a(b)c/g;
var m = "abc".match(re);
var u = new Uint8Array(4);
console.log(d.getTime(), m ? m[1] : "", u.length);`,
};

describe("#6480 lib-scan memo is output-neutral (scripts)", () => {
  itCompletesAsNode(SCRIPTS);
});
