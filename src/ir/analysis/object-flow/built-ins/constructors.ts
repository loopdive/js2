// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What `new` on the constructors of the language makes, and what they store in it.
import { type Known, NUMBER, only, ownObjects, present, STRING, UNDEFINED } from "../known.js";
import { argument } from "../objects.js";
import { BUFFERS_AND_VIEWS } from "./buffers-and-views.js";
import { type Call, first, insert, PROMISE } from "./calls.js";
import { KEYS } from "./collections.js";

export interface Constructor {
  /** The type to show for its objects. */
  readonly makes: string;
  readonly isIterable?: boolean;
  /** (#9765) What a typed array holds. */
  readonly element?: Known;
  /**
   * (#9849) One object of the analysis stands for all that it makes: a use of a variable is looked up in each object that
   * it can be, and files put hundreds of these into one. What code stores in one of them then counts for all.
   */
  readonly isOneForAll?: boolean;
  /** Runs on the new object. */
  readonly fill?: (call: Call) => void;
}

const fillError = ({ self, args, at, in: { machine } }: Call): void => {
  for (const name of ["message", "stack"]) machine.define(self, name, STRING);
  machine.define(self, "cause", machine.read(argument(args, 1), "cause", at));
};

const fillMap = (call: Call): void => {
  const { machine } = call.in;
  const parts = machine.elements(machine.iterate(present(first(call)), call.at), call.at);
  machine.define(call.self, KEYS, parts);
  insert(call, parts);
  fillWith("set", call, parts);
};

const fillSet = (call: Call): void => {
  const values = call.in.machine.iterate(present(first(call)), call.at);
  insert(call, values);
  fillWith("add", call, values);
};

/** The constructor calls the method that the file may have put in place of the built-in one. */
function fillWith(method: string, { self, at, in: { machine } }: Call, values: Known): void {
  const own = ownObjects(machine.read(self, method, at));
  machine.call(only(...own), self, { listed: [values, values] }, at);
}

const CONSTRUCTORS: Record<string, Constructor> = {
  AggregateError: {
    makes: "AggregateError",
    fill: (call) => {
      const { machine } = call.in;
      fillError({ ...call, args: { listed: call.args.listed.slice(1), more: call.args.more } });
      machine.define(call.self, "errors", call.in.array(call.at, machine.iterate(first(call), call.at)));
    },
  },
  Boolean: { makes: "Boolean" },
  Date: { makes: "Date" },
  Map: { makes: "Map<any, any>", fill: fillMap },
  Number: { makes: "Number" },
  Promise: {
    makes: PROMISE,
    fill: (call) => {
      const listed = call.in.settlers(call.at, "new", (value) => insert(call, value));
      call.in.machine.call(first(call), UNDEFINED, { listed }, call.at);
    },
  },
  RegExp: { makes: "RegExp", fill: ({ self, in: { machine } }) => machine.store(self, "lastIndex", NUMBER) },
  Set: { makes: "Set<any>", isIterable: true, fill: fillSet },
  String: { makes: "String", fill: (call) => insert(call, STRING) },
  WeakMap: { makes: "WeakMap<any, any>", fill: fillMap },
  WeakSet: { makes: "WeakSet<any>", fill: fillSet },
  ...BUFFERS_AND_VIEWS,
};

export const constructorAt = (path: string): Constructor | undefined =>
  CONSTRUCTORS[path] ?? (/^\w*Error$/.test(path) ? { makes: path, fill: fillError } : undefined);
