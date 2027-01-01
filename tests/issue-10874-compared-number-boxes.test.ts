// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10874: a version of a function for numbers compares them as numbers, not as the boxes it made for its general body.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { nodeOut } from "./helpers/node-out.js";
import { runWasiModule } from "./helpers/wasi-command.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const source = `
function compare(a, b) { return a === b ? 0 : a === undefined ? -1 : b === undefined ? 1 : a < b ? -1 : 1; }
function order(a, b) { return [a < b, a <= b, a > b, a >= b, a === b, a !== b].join(); }
function known(k) { let n = 0; for (let i = 0; i < 9; i++) { n += compare(i, k); out += order(i, k); } return n; }
var out = "";
const values = [undefined, null, 0, -0, 3, 1073741823, 1073741824, -1073741824, -1073741825, 0.5, NaN, Infinity, "3", "a", true, 5n];
for (const a of values) for (const b of values) out += compare(a, b) + ":" + order(a, b) + ";";
for (const k of [3, -0, NaN, 4.5, 1073741824]) out += known(k) + ";";
`;

it.each(["wasi", "linear"] as const)("compares the numbers on %s", async (target) => {
  const { wat, binary, errors } = await compile(`${source}console.log(out);`, {
    target,
    environment: "wasi",
    ir: true,
    fileName: "input.js",
    emitWat: true,
  });
  expect(errors.filter((e) => e.severity === "error")).toEqual([]);
  expect(await runWasiModule(binary, { args: [] })).toEqual({ out: `${nodeOut(source)}\n`, err: "", status: 0 });
  const guessed = watFunctionNames(wat).find((name) => /^compare.*\$guessed$/.test(name))!;
  const body = watFunction(wat, guessed);
  expect(body).toContain("f64.eq");
  expect(body).toContain("f64.lt");
  expect(watCallTargets(wat, body)).toEqual([]);
});
