// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What CPython's own `random.py` stands on. */
import { pythonLibrary } from "../../../../stdlib/generated/python-library.js";
import type { Expression } from "../../syntax.js";
import type { Residual } from "../residual.js";
import { COLLECTIONS_ABC } from "./collections.js";

const states = new WeakSet<Expression>();

/** The 625-word state permits all seed writes before it can escape or
 * shrink. Missing entropy remains a platform limitation (NotImplementedError),
 * as for explicit raises in mayRaise. */
export function checkTwisterCall(residual: Residual, name: string, args: readonly Expression[], call: Expression) {
  if (name === "new_state" && !args.length) {
    states.add(call);
  } else {
    const host = name === "seed_from_host" && args.length === 1;
    const integer = name === "seed_with" && args.length === 2 && args[1]?.kind === "int";
    if (!host && !integer) return;
    const origin = residual.justAssigned(args[0]);
    if (!origin || !states.has(origin)) return;
  }
  residual.checkedCalls.add(call);
}

/** The class of `Modules/_randommodule.c`, around the functions of `random-code.ts` that the run calls. */
const RANDOM_CORE = `
import _twister

class Random:
    _state = None

    def __init__(self, seed=None, /):
        Random.seed(self, seed)

    def seed(self, a=None, /):
        if self._state is None:
            self._state = _twister.new_state()
        if a is None:
            _twister.seed_from_host(self._state)
        elif isinstance(a, int):
            _twister.seed_with(self._state, a + 0)
        else:
            assert False, "a float as the seed of random numbers is not supported"

    def random(self):
        return _twister.random_random(self._state)

    def getrandbits(self, k):
        return _twister.getrandbits(self._state, k)

    def getstate(self):
        assert False, "the state of random numbers as an object is not supported"

    def setstate(self, state):
        assert False, "the state of random numbers as an object is not supported"
`;

const SHA2 = `
assert False, "a text as the seed of random numbers is not supported"
`;

export const RANDOM: readonly (readonly [string, string])[] = [
  ["random", pythonLibrary("random")!],
  ["string", pythonLibrary("string")!],
  ["_random", RANDOM_CORE],
  ["_sha2", SHA2],
  ["_collections_abc", COLLECTIONS_ABC],
];
