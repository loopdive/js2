// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What CPython's own `random.py` stands on. */
import { pythonLibrary } from "../../../../stdlib/generated/python-library.js";

/** The class of `Modules/_randommodule.c`, around the functions of `random-code.ts` that the run calls. */
const RANDOM_CORE = `
import _twister

class Random:
    _state = None

    def seed(self, a=None):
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

const OS = `
def __getattr__(name):
    assert name == "fork", f"os.{name} is not supported"
    raise AttributeError("module 'os' has no attribute 'fork'")

def urandom(size):
    assert False, "os.urandom() is not supported"
`;

const SEQUENCE = `
Sequence = (list, tuple, str, range)
`;

const OPERATOR = `
def index(value):
    if isinstance(value, int):
        return value + 0
    raise TypeError(f"'{type(value).__name__}' object cannot be interpreted as an integer")
`;

const ITERTOOLS = `
def accumulate(iterable):
    result = []
    for value in iterable:
        result.append(result[-1] + value if result else value)
    return iter(result)

def repeat(value, times):
    return iter([value] * times)
`;

const SHA2 = `
assert False, "a text as the seed of random numbers is not supported"
`;

export const RANDOM: readonly (readonly [string, string])[] = [
  ["random", pythonLibrary("random")!],
  ["bisect", pythonLibrary("bisect")!],
  // Its constants and functions. The classes behind them need regular expressions.
  ["string", pythonLibrary("string")!.split("\n####")[0]!],
  ["_random", RANDOM_CORE],
  ["_sha2", SHA2],
  ["_collections_abc", SEQUENCE],
  ["itertools", ITERTOOLS],
  ["operator", OPERATOR],
  ["os", OS],
];
