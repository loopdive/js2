// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Small modules of Python's library, each with the part that libraries ask for. */
import { COPY_MODULE } from "../../../../stdlib/generated/python-collections.js";
import { WEAKREF } from "./weakref.js";
import { SINGLE_DISPATCH } from "../../../../stdlib/generated/python-dispatch.js";
import { CLASS_HELPERS } from "../../../../stdlib/generated/python-platform.js";
import { INSPECT } from "./introspection.js";
import { CACHED_PROPERTY, ORDERING, WRAPPERS } from "../../../../stdlib/generated/python-functools.js";
const FUNCTOOLS = `
from types import GenericAlias
${CACHED_PROPERTY}
${ORDERING}
${WRAPPERS}
def lru_cache(maxsize=128, typed=False):
    if callable(maxsize):
        return lru_cache(128, typed)(maxsize)
    def decorate(fn):
        cache = {}
        @wraps(fn)
        def wrapper(*args, **kwargs):
            key = args, tuple(kwargs.items())
            if typed:
                key += (tuple(type(x) for x in args), tuple(type(x) for x in kwargs.values()))
            if key in cache:
                result = cache.pop(key)
            else:
                result = fn(*args, **kwargs)
                if maxsize is not None and maxsize <= 0:
                    return result
                if maxsize is not None and len(cache) >= maxsize:
                    del cache[next(iter(cache))]
            cache[key] = result
            return result
        wrapper.cache_clear = cache.clear
        return wrapper
    return decorate

def cache(fn):
    return lru_cache(None)(fn)

def partial(func, *given, **named):
    return lambda *args, **keywords: func(*given, *args, **{**named, **keywords})


def reduce(function, iterable, *initial):
    values = iter(iterable)
    result = initial[0] if initial else next(values)
    for value in values:
        result = function(result, value)
    return result

from types import MappingProxyType, UnionType
from abc import get_cache_token
${SINGLE_DISPATCH}
`;

const ITERTOOLS = `
from _staged import islice, zip_longest

def count(start=0, step=1):
    while True:
        yield start
        start = start + step


def product(*iterables, repeat=1):
    from operator import index
    repeat = index(repeat)
    if repeat < 0:
        raise ValueError("repeat argument cannot be negative")
    pools = tuple(tuple(it) for it in iterables) * repeat if repeat else ()
    return _choices(pools, False)


def permutations(iterable, r=None):
    pool = tuple(iterable)
    if r is None:
        r = len(pool)
    if not isinstance(r, int):
        raise TypeError("Expected int as r")
    if r < 0:
        raise ValueError("r must be non-negative")
    if r > len(pool):
        return iter(())
    return _choices((pool,) * r, True)


def _choices(pools, distinct):
    if not pools:
        yield ()
        return
    if not all(pools):
        return
    indices = [-1] * len(pools)
    depth = 0
    while depth >= 0:
        indices[depth] += 1
        if indices[depth] == len(pools[depth]):
            indices[depth] = -1
            depth -= 1
        elif not distinct or indices[depth] not in indices[:depth]:
            if depth + 1 == len(pools):
                yield tuple(p[i] for p, i in zip(pools, indices))
            else:
                depth += 1


def takewhile(predicate, iterable, /):
    for item in iterable:
        if not predicate(item):
            break
        yield item


def batched(iterable, n, *, strict=False):
    """Batch data into tuples of length n. The last batch may be shorter than n.

Loops over the input iterable and accumulates data into tuples
up to size n.  The input is consumed lazily, just enough to
fill a batch.  The result is yielded as soon as a batch is full
or when the input iterable is exhausted.

    >>> for batch in batched('ABCDEFG', 3):
    ...     print(batch)
    ...
    ('A', 'B', 'C')
    ('D', 'E', 'F')
    ('G',)

If "strict" is True, raises a ValueError if the final batch is shorter
than n."""
    from operator import index
    n = index(n)
    if n < 1:
        raise ValueError("n must be at least one")
    return _batches(iter(iterable), n, strict)


def _batches(items, n, strict):
    while True:
        batch = tuple(islice(items, n))
        if not batch:
            return
        if strict and len(batch) != n:
            raise ValueError("batched(): incomplete batch")
        yield batch


def chain(*iterables):
    for iterable in iterables:
        yield from iterable


chain.from_iterable = lambda groups, /: (item for group in groups for item in group)


def filterfalse(predicate, iterable, /):
    for item in iterable:
        if not (item if predicate is None else predicate(item)):
            yield item


def starmap(function, iterable, /):
    for args in iterable:
        yield function(*args)


def combinations(iterable, r):
    from operator import index
    r = index(r)
    pool = tuple(iterable)
    if r < 0:
        raise ValueError("r must be non-negative")
    return _combinations(pool, r)


def _combinations(pool, r):
    n = len(pool)
    if r > n:
        return
    positions = list(range(r))
    while True:
        yield tuple(pool[i] for i in positions)
        i = r - 1
        while i >= 0 and positions[i] == n - r + i:
            i -= 1
        if i < 0:
            return
        positions[i] += 1
        for j in range(i + 1, r):
            positions[j] = positions[j - 1] + 1


def accumulate(iterable):
    result = []
    for value in iterable:
        result.append(result[-1] + value if result else value)
    return iter(result)


def repeat(value, times):
    return iter([value] * times)


def product(*iterables, repeat=1):
    found = [()]
    for values in [tuple(values) for values in iterables] * repeat:
        found = [(*one, value) for one in found for value in values]
    return iter(found)

`;

const NUMBERS = `
class _Question(type):
    def __instancecheck__(self, value):
        return isinstance(value, self._types)


class Integral(metaclass=_Question):
    _types = int


class Real(metaclass=_Question):
    _types = (int, float)


class Complex(metaclass=_Question):
    _types = (int, float, complex)


Number = Complex
`;

export const TOOLS: readonly (readonly [string, string])[] = [
  [
    "types",
    `
import _staged
${CLASS_HELPERS}
ModuleType = type(_staged)
GenericAlias = type(list[int])
UnionType = type(int | str)
GeneratorType = _staged.suspension_type("generator")
CoroutineType = _staged.suspension_type("coroutine")
AsyncGeneratorType = _staged.suspension_type("async_generator")
FrameType = _staged.suspension_type("frame")
TracebackType = _staged.suspension_type("traceback")
CodeType = type((lambda: None).__code__)
coroutine = _staged.iterable_coroutine
NoneType = type(None)
NotImplementedType = type(NotImplemented)
EllipsisType = type(...)
BuiltinFunctionType = type(len)
FunctionType = type(lambda: None)
class _Sample:
    __slots__ = ("member",)
    def method(self):
        pass
MethodType = type(_Sample().method)
MethodWrapperType = type(_Sample().__getattribute__)
BuiltinMethodType = BuiltinFunctionType
MemberDescriptorType = type(_Sample.member)
class _Storage: pass
GetSetDescriptorType = type(_Storage.__dict__["__dict__"])
del _Storage
del _Sample

class MappingProxyType:
    def __init__(self, names, /):
        if isinstance(names, (list, tuple)) or not (isinstance(names, (dict, str, bytes, bytearray, range, memoryview)) or hasattr(type(names), "__getitem__")):
            raise TypeError("mappingproxy() argument must be a mapping, not " + type(names).__name__)
        self._mapping = names

    def __getitem__(self, key):
        return self._mapping[key]

    def __len__(self):
        return len(self._mapping)

    def __iter__(self):
        return iter(self._mapping)

    def __eq__(self, other):
        if isinstance(other, MappingProxyType):
            other = other._mapping
        return self._mapping == other

    def __repr__(self):
        return "mappingproxy(" + repr(self._mapping) + ")"

    def get(self, key, default=None):
        return self._mapping.get(key, default)

    def items(self):
        return self._mapping.items()

    def keys(self):
        return self._mapping.keys()

    def values(self):
        return self._mapping.values()

class SimpleNamespace:
    def __init__(self, iterable=(), /, **kwargs):
        self.__dict__.update(dict(iterable))
        self.__dict__.update(kwargs)

    def __repr__(self):
        name = "namespace" if type(self) is SimpleNamespace else type(self).__name__
        return name + "(" + ", ".join(f"{key}={value!r}" for key, value in self.__dict__.items()) + ")"
`,
  ],
  ["functools", FUNCTOOLS],
  ["inspect", INSPECT],
  ["copy", COPY_MODULE],
  ["itertools", ITERTOOLS],
  ["numbers", NUMBERS],
  ["weakref", WEAKREF],
];
