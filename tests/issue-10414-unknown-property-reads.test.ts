// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it, vi } from "vitest";
import { CallLimit } from "../src/ir/analysis/object-flow/call-limit.js";
import { Clock } from "../src/ir/analysis/object-flow/clock.js";
import { Growth, Walk } from "../src/ir/analysis/object-flow/facts.js";
import { From, type Known, NONE, NUMBER, only, open, STRING } from "../src/ir/analysis/object-flow/known.js";
import {
  AbstractObject,
  ANY,
  Cell,
  INDEX,
  type Key,
  NUMBERED,
  SYMBOL,
} from "../src/ir/analysis/object-flow/objects.js";
import { PropertyValues } from "../src/ir/analysis/object-flow/property-values.js";
import { ts } from "../src/ts-api.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const at = ts.factory.createIdentifier("key");
const noCall = () => NONE;

function object(growth = new Growth()) {
  const progress = {
    growth,
    clock: new Clock([]),
    outside: { alsoIn: () => [] },
    limit: new CallLimit(Infinity, true),
  };
  return new AbstractObject({ at, site: {}, isOnlyOne: () => true }, { name: "test" }, progress);
}

function read(subject: AbstractObject, key: Key = ANY) {
  const found = new Cell();
  subject.read(key, noCall, found, NONE);
  return [...found.types];
}

describe("#10414 reads of an unknown key", () => {
  it("replays only the contributions, but still depends on every candidate", () => {
    const growth = new Growth();
    const subject = object(growth);
    for (let i = 0; i < 64; i++) subject.store("key" + i, NUMBER, noCall);
    const before = growth.count;
    const found = new Cell();
    const add = vi.spyOn(found, "add");
    subject.read(ANY, noCall, found, NONE);
    expect(add.mock.calls.filter(([value]) => value.types.has("number"))).toHaveLength(1);
    const first = new Walk();
    const second = new Walk();
    for (const walk of [first, second]) growth.during(walk, () => expect(read(subject)).toEqual(["number"]));
    expect(growth.count).toBe(before);
    subject.store("key60", NUMBER, noCall);
    expect(first.isDue || second.isDue).toBe(false);
    subject.store("key60", STRING, noCall);
    expect(first.isDue && second.isDue).toBe(true);
    expect(growth.count - before).toBe(2);
    growth.during(first, () => expect(read(subject)).toEqual(["number", "string"]));
    subject.store("late", only("boolean"), noCall);
    expect(first.isDue).toBe(true);
    expect(read(subject)).toEqual(["number", "string", "boolean"]);
    expect(read(subject, "key60")).toEqual(["number", "string"]);
  });

  it("keeps the first open source, handout filtering and each change to a partial result", () => {
    const subject = object();
    const escaped = object();
    const values = [
      only(escaped),
      NUMBER,
      NUMBER,
      open("first", at, From.given),
      STRING,
      only(escaped),
      open("later", at, From.host),
    ];
    values.forEach((value, i) => subject.store("name" + i, value, noCall));
    const compare = (initial: Known) => {
      const expected = new Growth();
      const actual = new Growth();
      const whole = new Cell(expected);
      const result = new Cell(actual);
      whole.add(initial);
      result.add(initial);
      for (const value of values) whole.add(value);
      subject.read(ANY, noCall, result, NONE);
      expect([...result.types]).toEqual([...whole.types]);
      expect(result.open).toEqual(whole.open);
      expect([actual.count, actual.values]).toEqual([expected.count, expected.values]);
    };
    compare(NONE);
    escaped.release(escaped);
    compare(NONE);
    compare(open("seed", at, From.loader));
  });

  it("tracks changes to an earlier skipped cell and stores at new moments", () => {
    const growth = new Growth();
    const clock = new Clock([]);
    const values = new PropertyValues(clock, growth, () => new Cell(growth));
    values.add("a", NUMBER, 1);
    values.add("b", NUMBER, 1);
    values.add("c", open("late", at, From.method), 1);
    const collect = () => {
      const result = new Cell();
      for (const cell of values.matching(ANY)) result.add(cell);
      return result.open?.reason;
    };
    const walk = new Walk();
    expect(collect()).toBe("late");
    growth.during(walk, () => expect(collect()).toBe("late"));
    values.add("b", open("early", at, From.method), 1);
    expect(walk.isDue).toBe(true);
    expect(collect()).toBe("early");
    growth.during(walk, collect);
    values.add("b", NUMBER, 2);
    expect(walk.isDue).toBe(true);
    collect();
    growth.during(walk, collect);
    values.settle("b", "present");
    expect(walk.isDue).toBe(true);
  });

  it("keeps private names, symbols, numbered names and true indices separate", () => {
    const growth = new Growth();
    const subject = object(growth);
    for (const name of ["key", "0", "x7", "xundefined", "#7", SYMBOL]) subject.store(name, only(name), noCall);
    expect(read(subject)).toEqual(["key", "0", "x7", "xundefined"]);
    expect(read(subject, INDEX)).toEqual(["0"]);
    expect(read(subject, NUMBERED)).toEqual(["0", "x7", "xundefined"]);
    const walk = new Walk();
    growth.during(walk, () => read(subject));
    for (const name of ["#7", SYMBOL]) subject.store(name, NUMBER, noCall);
    expect(walk.isDue).toBe(false);
    expect(read(subject)).toEqual(["key", "0", "x7", "xundefined"]);
    expect(read(subject, SYMBOL)).toEqual([SYMBOL, "number"]);
  });

  it("updates the dependency after a walk starts reading a narrower set of keys", () => {
    const growth = new Growth();
    const subject = object(growth);
    for (const name of ["x", "y", "0"]) subject.store(name, NUMBER, noCall);
    const walk = new Walk();
    read(subject);
    growth.during(walk, () => expect(read(subject)).toEqual(["number"]));
    subject.store("z", STRING, noCall);
    expect(walk.isDue).toBe(true);
    growth.during(walk, () => expect(read(subject, INDEX)).toEqual(["number"]));
    subject.store("y", STRING, noCall);
    growth.during(walk, () => expect(read(subject, INDEX)).toEqual(["number"]));
    subject.store("0", only("boolean"), noCall);
    expect(walk.isDue).toBe(true);
    expect(read(subject, INDEX)).toEqual(["number", "boolean"]);
    expect(read(subject)).toEqual(["number", "string", "boolean"]);
  });

  it("keeps getters, setters, prototypes and objects passed to other code live", () => {
    const subject = object(),
      proto = object(),
      other = object();
    subject.store("n", NUMBER, noCall);
    subject.store("n2", NUMBER, noCall);
    expect(read(subject)).toEqual(["number"]);
    subject.prototypes.add(only(proto));
    proto.store("base", STRING, noCall);
    subject.release(other);
    other.store("other", only("boolean"), noCall);
    subject.define("get", "a", only("read"), at);
    subject.define("set", "b", only("write"), at);
    const calls: string[] = [];
    const run = (accessor: Known) => {
      calls.push(String([...accessor.types][0]));
      return only("bigint");
    };
    const found = new Cell();
    subject.read(ANY, run, found, NONE);
    subject.runSetters(ANY, run);
    expect(calls).toEqual(["read", "write"]);
    expect([...found.types]).toEqual(["number", "bigint", "boolean", "string"]);
  });

  it.each(["wasmgc", "linear"] as const)(
    "matches Node across writes and accessor changes on %s",
    async (backend) => {
      await agreesWithNode(
        `
      var o={a:1,b:1,c:1,d:1}, calls=0;
      function read(name){return o[name];}
      var out=""+read("b");
      o.b="text";
      out+=":"+read("b");
      Object.defineProperty(o,"c",{get(){calls++;return o.b.length;}});
      out+=":"+read("c")+":"+calls;
      o.late=false;
      out+=":"+read("late");
    `,
        true,
        { ...runnerOptions(), ...laneOptions(backend) },
        freshRealmOut,
      );
    },
    90000,
  );
});
