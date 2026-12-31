// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What the functions of promises give, store and call.
import { From, join, type Known, NONE, objectsOf, only, open, STRING, UNDEFINED } from "../known.js";
import { argument } from "../objects.js";
import { type Call, callAdded, first, PROMISE, type Row } from "./calls.js";

const settledElements = (call: Call): Known =>
  call.in.machine.settled(call.in.machine.iterate(first(call), call.at), call.at);

/** What a promise can be rejected with. */
const rejection = ({ at, in: builtIns }: Call): Known => {
  const { machine } = builtIns;
  return join(machine.thrown, builtIns.error(at), machine.audit?.shared(at) ?? NONE);
};

/** What `then` gives: the result of either callback, or the value itself. */
function afterwards(call: Call, fulfilled: Known, rejected: Known): Known {
  const { self, at, in: builtIns } = call;
  const { machine } = builtIns;
  const value = machine.settled(self, at);
  const results = [
    machine.call(fulfilled, UNDEFINED, { listed: [value] }, at),
    machine.call(rejected, UNDEFINED, { listed: [rejection(call)] }, at),
  ];
  return builtIns.promise(at, join(value, ...results));
}

/** `catch` and `finally` call the `then` of the file with these, and give what it gives. */
function ownThen(call: Call, ...listed: readonly Known[]): Known {
  const { self, at } = call;
  const isPromise = [...self.types].every((type) => typeof type !== "string" && type.name === PROMISE);
  return join(
    callAdded(call, self, "then", { listed }),
    isPromise ? NONE : open("result of a then that is not that of a promise", at),
  );
}

export const PROMISES: Record<string, Row> = {
  "Promise.resolve": (call) => {
    const promises = objectsOf(first(call)).filter(({ name }) => name === PROMISE);
    return join(call.in.promise(call.at, first(call)), only(...promises));
  },
  "Promise.withResolvers": ({ at, in: builtIns }) => {
    const promise = builtIns.promise(at, NONE);
    const [resolve, reject] = builtIns.settlers(at, "with resolvers", (value) => {
      for (const { elements } of objectsOf(promise)) elements.add(value);
    });
    const made = only(builtIns.object(at, "with resolvers"));
    for (const [name, value] of Object.entries({ promise, resolve: resolve!, reject: reject! }))
      builtIns.machine.define(made, name, value);
    return made;
  },
  "Promise.reject": (call) => {
    call.in.machine.thrown.add(first(call));
    return call.in.promise(call.at, NONE);
  },
  "Promise.all": (call) => call.in.promise(call.at, call.in.array(call.at, settledElements(call))),
  "Promise.allSettled": (call) => {
    const { machine } = call.in;
    const settled = only(call.in.object(call.at, "settled"));
    machine.define(settled, "status", STRING);
    machine.define(settled, "value", settledElements(call));
    machine.define(settled, "reason", rejection(call));
    return call.in.promise(call.at, call.in.array(call.at, settled));
  },
  "Promise.race": (call) => call.in.promise(call.at, settledElements(call)),
  "Promise.any": (call) => call.in.promise(call.at, settledElements(call)),
  "Promise.prototype.then": (call) => afterwards(call, argument(call.args, 0), argument(call.args, 1)),
  "Promise.prototype.catch": (call) =>
    join(afterwards(call, UNDEFINED, first(call)), ownThen(call, UNDEFINED, first(call))),
  "Promise.prototype.finally": (call) => {
    call.in.machine.call(first(call), UNDEFINED, { listed: [] }, call.at);
    // It hands on what is no function, and otherwise a function of its own that calls it.
    const passed = join(first(call), open("function that finally makes", call.at, From.given));
    return join(call.in.promise(call.at, call.self), ownThen(call, passed, passed));
  },
};
