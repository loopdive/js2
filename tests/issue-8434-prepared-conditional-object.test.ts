// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8434 — an ordinary object that a conditional chooses is the dynamic value on the Prepared path.
import { describe, it } from "vitest";

import { agreesWithNode } from "./helpers/prepared-node-agreement.js";

const SLOW = 600_000;

describe("#8434 an object chosen by a conditional", () => {
  it(
    "is boxed as an object, whichever arm makes it",
    () =>
      agreesWithNode(`var log = [];
function pick(c) { return c ? { v: 1 } : { w: 2 }; }
function nested(a, b) { return a ? (b ? { v: "ab" } : { v: "a" }) : { v: "none" }; }
function orNull(c) { return c ? { v: 3 } : null; }
function bare(c) { return c ? Object.create(null) : { v: 4 }; }
log.push(pick(true).v, pick(false).v, pick(false).w);
log.push(nested(1, 1).v, nested(1, 0).v, nested(0, 1).v);
log.push(orNull(1).v, orNull(0));
log.push(Object.getPrototypeOf(bare(1)), bare(0).v);
var top = log.length ? { v: 5 } : { v: 6 };
log.push(top.v, typeof top);
var out = log.map(String).join();`),
    SLOW,
  );
});
