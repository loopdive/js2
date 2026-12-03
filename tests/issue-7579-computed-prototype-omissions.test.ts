// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("refuses a new computed root property that could mask a nearer native member", async () => {
  await abortsAtRunTime(
    `function put(object, key) { object[key] = 77; }
function read(object, key) { return object[key]; }
put(Object.prototype, "map");
var out = typeof read([], "map");`,
    runnerOptions(),
    undefined,
    freshRealmOut,
  );
}, 300_000);

it("keeps existing computed inherited hits and supports ordinary computed writes", async () => {
  await agreesWithNode(
    `function put(object, key) { object[key] = 77; }
function read(object, key) { return object[key]; }
function fn() {}
var receiver = {};
Object.prototype.watch = 40;
put(Object.prototype, "watch");
put(receiver, "own");
var out = typeof read(fn, "call") + typeof read(fn, "hasOwnProperty")
  + typeof read(new Number(1), "hasOwnProperty") + typeof read(new Error(), "hasOwnProperty")
  + read(receiver, "watch") + read(receiver, "own");`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 300_000);
