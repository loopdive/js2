// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9081) The Unicode properties the General_Category partition cannot answer (`Alphabetic`, `Script=Greek`). Their
 * members are too many to link them all, so a module links those its own texts spell: a pattern put together at run
 * time from such a text compiles, and a module that spells none carries nothing.
 */
import { ST, ag, fixedArray, spells, type RxEnv } from "./env.js";
import { add, anyOf, c, call, get, if_, inc, lt, ret, set, whileLoop, type Locals, type X } from "./dsl.js";
import { unsupported } from "./core.js";

/** Append the members of the property named by the `length` units at `start` to the pool and return, or refuse. */
export function appendNamedProperty(E: RxEnv, L: Locals, start: X, length: X): X {
  if (E.namedProperties.length === 0) return unsupported(E);
  const BOUNDS = L.add("bounds", { kind: "ref_null", typeIdx: E.arr });
  const I = L.add("i");
  const N = L.add("n");
  return [
    ...E.namedProperties.flatMap(({ names, bounds }) =>
      if_(anyOf(...names.map((name) => spells(E, start, length, name, true))), [
        ...set(BOUNDS, fixedArray(E, bounds)),
        ...set(N, c(bounds.length)),
      ]),
    ),
    ...if_(lt(get(N), c(1)), unsupported(E)),
    ...whileLoop("ranges", lt(get(I), get(N)), [
      ...call(E.fn.range, ST, ag(E, get(BOUNDS), get(I)), ag(E, get(BOUNDS), add(get(I), c(1)))),
      ...inc(I, 2),
    ]),
    ...ret(),
  ];
}
