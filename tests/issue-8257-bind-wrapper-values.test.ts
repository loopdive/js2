// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const check = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

it(
  "retains bound wrapper targets and distinguishes omitted arguments from undefined",
  () =>
    check(`var n = Number.bind(null, "41"), s = String.bind(null), b = Boolean.bind(null);
var out = [n(99), s(), s(undefined), b(0), b(1)].join("|");`),
  300_000,
);

it(
  "observes a replacement inherited bind with the constructor as receiver",
  () =>
    check(`Function.prototype.bind = function () { return this === Number ? "changed" : "wrong"; };
var out = Number.bind(null);`),
  300_000,
);
