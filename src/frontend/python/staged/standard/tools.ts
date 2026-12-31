// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Small modules of Python's library, each with the part that libraries ask for. */
const FUNCTOOLS = `
def update_wrapper(wrapper, wrapped):
    for name in ("__name__", "__qualname__"):
        if hasattr(wrapped, name):
            setattr(wrapper, name, getattr(wrapped, name))
    wrapper.__wrapped__ = wrapped
    return wrapper


def wraps(wrapped):
    return lambda wrapper: update_wrapper(wrapper, wrapped)


def partial(func, *given, **named):
    return lambda *args, **keywords: func(*given, *args, **{**named, **keywords})


def reduce(function, iterable, *initial):
    values = iter(iterable)
    result = initial[0] if initial else next(values)
    for value in values:
        result = function(result, value)
    return result
`;

const ITERTOOLS = `
def chain(*iterables):
    for iterable in iterables:
        yield from iterable


def islice(iterable, *bounds):
    start, stop, step = (0, *bounds, 1) if len(bounds) == 1 else (*bounds, 1)[:3]
    index, following = 0, start or 0
    values = iter(iterable)
    while stop is None or following < stop:
        while index < following:
            if next(values, _END) is _END:
                return
            index += 1
        value = next(values, _END)
        if value is _END:
            return
        yield value
        index += 1
        following += step or 1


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


class _End:
    pass


_END = _End()
`;

const NUMBERS = `
class _Question(type):
    def __instancecheck__(self, value):
        return isinstance(value, self._types)


class Integral(metaclass=_Question):
    _types = int


class Real(metaclass=_Question):
    _types = (int, float)


Number = Real
`;

const OPERATOR = `
def index(value):
    if isinstance(value, int):
        return value + 0
    if hasattr(type(value), "__index__"):
        return value.__index__()
    raise TypeError(f"'{type(value).__name__}' object cannot be interpreted as an integer")
`;

/** A warning is a line on the error output, which the programs do not have: it is left out. */
const WARNINGS = `
def warn(message, category=None, stacklevel=1, source=None):
    return None


def filterwarnings(action, message="", category=None, module="", lineno=0, append=False):
    return None


def simplefilter(action, category=None, lineno=0, append=False):
    return None
`;

/** Nothing is freed while the evaluation runs. */
const WEAKREF = `
def ref(object):
    return lambda: object
`;

// ABCMeta assigns __abstractmethods__ after type.__new__ runs __init_subclass__.
// In that hook the namespace and bases already describe the eventual class.
const INSPECT = `
def isabstract(object):
    if not isinstance(object, type):
        return False
    if hasattr(object, "__abstractmethods__"):
        return bool(object.__abstractmethods__)
    from abc import ABCMeta
    if not isinstance(object, ABCMeta):
        return False
    for member in object.__dict__.values():
        if getattr(member, "__isabstractmethod__", False):
            return True
    for base in object.__bases__:
        for key in getattr(base, "__abstractmethods__", ()):
            if getattr(getattr(object, key, None), "__isabstractmethod__", False):
                return True
    return False
`;

export const TOOLS: readonly (readonly [string, string])[] = [
  ["functools", FUNCTOOLS],
  ["inspect", INSPECT],
  ["itertools", ITERTOOLS],
  ["numbers", NUMBERS],
  ["operator", OPERATOR],
  ["warnings", WARNINGS],
  ["weakref", WEAKREF],
];
