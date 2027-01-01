// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10804 — a wide record has a slot for numbers only where no write shows something better kept in a slot for any value:
// whole numbers that a float would have to be converted from, or no number at all.
import { expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunctionNames } from "./helpers/wat-functions.js";

const names = Array.from({ length: 128 }, (_, i) => `o.wide${i} = ${i};`).join(" ");
const PROGRAM = `"use strict";
(function (o) { ${names} delete o.wide0; })({});
var out = "";
function show(v) { out += String(v) + ";"; }
function Type(id) { this.size = 1; this.part = 2; this.flags = 3; this.type = 0; this.id = id; }
function Other(id) { this.size = 3; this.part = 4; this.flags = 5; this.type = 0; this.id = id; }
function link(t, other) { t.type = other; t.part = other.size / 4; t.flags = ~~other.size; return t; }
${Array.from({ length: 24 }, (_, i) => `function link${i}(t, other) { t.type = other; }`).join("\n")}
var links = [link0, ${Array.from({ length: 23 }, (_, i) => `link${i + 1}`).join()}];
var makers = [Type, Other], all = [];
function make(i) { return new (makers[i & 1])(i); }
for (var i = 0; i < 6; i++) all.push(link(make(i), all[i - 1] || make(9)));
links[3](all[3], all[2]);
for (var i = 0; i < 6; i++) { var t = all[i]; show(t.size); show(t.part); show(t.flags); show(t.type.part); }
`;

it("keeps whole numbers and objects out of slots for numbers", async () => {
  const { wat, errors } = await compileAfterRpc(PROGRAM, { ...runnerOptions(), emitWat: true });
  expect(errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const kinds = watFunctionNames(wat!).flatMap((name) => /^__read_expected_(\w+)_\d+$/.exec(name)?.[1] ?? []);
  // `size` and `part`. `flags` has words, and most writes of `type` have objects.
  expect(kinds.sort()).toEqual(["f64", "i32"]);
  await agreesWithNode(PROGRAM, false, runnerOptions(), freshRealmOut);
}, 120_000);
