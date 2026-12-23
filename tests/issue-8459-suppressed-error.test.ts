// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8459 — SuppressedError on the Prepared path: an Error constructor of the realm with its own `error` and
// `suppressed`. The expected answers are written out from the specification, since node 22 has no SuppressedError.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;

const answers = (body: string, expected: string) => agreesWithNode(body, true, runnerOptions(), () => expected);

it(
  "is a realm Error constructor: chain, length, name and prototype object",
  async () =>
    answers(
      `var p = SuppressedError.prototype;
var out = [typeof SuppressedError, SuppressedError.length, SuppressedError.name, p.name, "[" + p.message + "]",
  p.constructor === SuppressedError, Object.getPrototypeOf(SuppressedError) === Error,
  Object.getPrototypeOf(p) === Error.prototype, p.hasOwnProperty("error"), p.hasOwnProperty("suppressed"),
  Error.isError(SuppressedError), Error.isError(p), Error.isError(new SuppressedError())].join();`,
      "function,3,SuppressedError,SuppressedError,[],true,true,true,false,false,false,false,true",
    ),
  SLOW,
);

it(
  "defines message, error and suppressed in that order, hidden, with no message or cause that was not given",
  async () =>
    answers(
      `var log = [], first = {}, message = { toString: function () { log.push("text"); return "msg"; } };
var e = new SuppressedError(first, 2, message), d = Object.getOwnPropertyDescriptor(e, "error"), called = SuppressedError(), thrown;
try { new SuppressedError(1, 2, { toString: function () { throw first; } }); } catch (x) { thrown = x; }
var out = [e.error === first, e.suppressed, e.message, String(e), log.length, e instanceof SuppressedError, e instanceof Error,
  Object.getOwnPropertyNames(e).join("|"), d.writable, d.enumerable, d.configurable, Object.keys(e).length, thrown === first,
  called instanceof SuppressedError, Object.getOwnPropertyNames(called).join("|"), called.error, called.suppressed,
  new SuppressedError(1, 2, "x", { cause: 3 }).hasOwnProperty("cause")].join();`,
      "true,2,msg,SuppressedError: msg,1,true,true,message|error|suppressed,true,false,true,0,true,true,error|suppressed,,,false",
    ),
  SLOW,
);

it(
  "leaves AggregateError's operands and order as they were",
  async () =>
    answers(
      `var e = new AggregateError([1, 2, 3], "m", { cause: 7 }), total = 0;
for (var i = 0; i < 3; i++) total += new AggregateError([i, i]).errors.length;
var out = [e.errors.join("|"), e.message, e.cause, Object.getOwnPropertyNames(e).join("|"), total].join();`,
      "1|2|3,m,7,message|cause|errors,6",
    ),
  SLOW,
);
