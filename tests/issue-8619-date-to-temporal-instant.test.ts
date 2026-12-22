// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8619 — Date.prototype.toTemporalInstant: a program with the library in front on the standalone Prepared path. The
// program never names Temporal, because the method has to exist there too.
import { describe, expect, it } from "vitest";
import { abortBodies, agreesWithNode, nodeOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { linkedTemporalLibrary } from "./helpers/temporal-library.js";

const SLOW = 240_000;

/** One program: the library makes each compile expensive. */
const PROGRAM = `${linkedTemporalLibrary()}
var r = [];
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
var method = Date.prototype.toTemporalInstant;
// the exact time
r.push(new Date(0).toTemporalInstant(), new Date(1577934245678).toTemporalInstant(), new Date(-1).toTemporalInstant(), new Date(Date.UTC(2020, 1, 29, 12)).toTemporalInstant());
r.push(new Date(-8.64e15).toTemporalInstant(), new Date(8.64e15).toTemporalInstant(), new Date(-1).toTemporalInstant().epochMilliseconds, new Date(5).toTemporalInstant().add({ nanoseconds: 1 }));
// receivers that are not a valid Date
r.push(attempt(() => new Date(NaN).toTemporalInstant()), attempt(() => method.call(0)), attempt(() => method.call(null)), attempt(() => method.call(undefined)), attempt(() => method.call("2020")), attempt(() => method.call({})), attempt(() => method.call(Date.prototype)), attempt(() => method.call(Symbol())));
// the function
var d = Object.getOwnPropertyDescriptor(Date.prototype, "toTemporalInstant");
r.push(typeof method, method.name, method.length, d.writable, d.enumerable, d.configurable, attempt(() => new method()), Object.getOwnPropertyDescriptor(method, "prototype"));
var out = r.join();`;

const ANSWER =
  "1970-01-01T00:00:00Z,2020-01-02T03:04:05.678Z,1969-12-31T23:59:59.999Z,2020-02-29T12:00:00Z," +
  "-271821-04-20T00:00:00Z,+275760-09-13T00:00:00Z,-1,1970-01-01T00:00:00.005000001Z," +
  "RangeError,TypeError,TypeError,TypeError,TypeError,TypeError,TypeError,TypeError," +
  "function,toTemporalInstant,0,true,false,true,TypeError,";

describe("with the library in front", () => {
  it("answers as the specification says, in node", () => {
    expect(nodeOut(PROGRAM)).toBe(ANSWER);
  });

  it(
    "compiles every body on the Prepared path",
    async () => {
      expect(await abortBodies(PROGRAM, runnerOptions())).toEqual([]);
    },
    SLOW,
  );

  it(
    "agrees with node on the Prepared path",
    async () => {
      await agreesWithNode(PROGRAM, false, runnerOptions());
    },
    SLOW,
  );
});
