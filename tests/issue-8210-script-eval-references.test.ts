// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it(
  "keeps script receiver bindings when an eval reference is not a direct call",
  () =>
    agreesWithNode(
      `
this.p1 = 1;
var out = "";
var obj = {p1: 2, eval: 3};
for (var key in obj) with (obj) {
  out += p1;
  break;
  p5 = eval;
}
out += "," + p1;
try { p5; out += "bad"; } catch (e) { out += e.name; }`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);
