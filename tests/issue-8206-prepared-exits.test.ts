// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

it(
  "creates function bindings before exit without executing their initializers",
  () =>
    agrees(`
var effects = 0, value = 99;
function read() { return value; var unused = ++effects; var value = 7; }
function fail() { throw value; var value = ++effects; }
function capture() { var g = function(){return x;}; return g; var x = ++effects; }
function param(a) { return a; var a = ++effects; }
var thrown = 1;
try { fail(); } catch(e) { thrown = e; }
var out = [read() === undefined, thrown === undefined, capture()() === undefined, param(8), effects].join("|");`),
  180000,
);

it(
  "resolves with bindings before return and still executes finally",
  () =>
    agrees(`
var effects = 0, x = 33;
function choose(o) { with(o) { return x; var x = ++effects; } }
function conditional(flag) { if (flag) { return 7; var dead = ++effects; } effects++; return 8; }
function cleanup() { try { return 9; effects += 5; } finally { effects += 2; } }
var out = [choose({}) === undefined, choose({x:4}), conditional(false), conditional(true), cleanup(), effects].join("|");`),
  180000,
);
