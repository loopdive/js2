// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Part of `numpy.random`: the parameters of distributions with their checks, and where numbers are drawn to. */
export const PARAMETERS = `
import _kernels as _k
import _staged
import operator
import numpy as np
import numpy._core.multiarray as mu
import numpy._core.numerictypes as nt

_int, _float, _bool = int, float, bool


# The parameters of distributions

class _Given:
    """A parameter: one number, or an array with a number for each draw."""

    def __init__(self, value, name):
        value = value if isinstance(value, (int, float, nt.generic)) else mu.asarray(value)
        self.is_one = value.ndim == 0 if isinstance(value, mu.ndarray) else True
        self.value = nt._plain(value) if self.is_one else value
        self.shape = () if self.is_one else value.shape
        self.name = name

    def every(self, holds):
        found = holds(self.value)
        return found if self.is_one else _bool(found.all())

    def some(self, holds):
        return _any_is(holds(self.value))

    @property
    def is_negative(self):
        if self.is_one:
            return self.value < 0 or (self.value == 0 and _bool(np.signbit(_float(self.value))))
        return _any_is(np.signbit(self.value) & ~np.isnan(self.value))


def _any_is(found):
    """Whether something holds for a number, or for one of an array."""
    return _bool(found if isinstance(found, _bool) else found.any())


def _refused(text):
    raise ValueError(text)


def _any(given, name, nans):
    pass


def _non_negative(given, name, nans):
    given.is_negative and _refused(f"{name} < 0")


def _positive(given, name, nans):
    given.some(lambda value: value <= 0) and _refused(f"{name} <= 0")


def _number_above_0(given, name, nans):
    given.some(lambda value: value != value) and _refused(f"{name} must not be NaN")
    _positive(given, name, nans)


def _from_0_to_1(given, name, nans):
    given.every(lambda value: value >= 0) and given.every(lambda value: value <= 1) or _refused(f"{name} < 0, {name} > 1 or {name} {nans}")


def _above_0_to_1(given, name, nans):
    given.every(lambda value: value > 0) and given.every(lambda value: value <= 1) or _refused(f"{name} <= 0, {name} > 1 or {name} contains NaNs")


def _from_0_below_1(given, name, nans):
    given.every(lambda value: value >= 0) and given.every(lambda value: value < 1) or _refused(f"{name} < 0, {name} >= 1 or {name} {nans}")


def _above_1(given, name, nans):
    given.every(lambda value: value > 1) or _refused(f"{name} <= 1 or {name} {nans}")


def _from_1(given, name, nans):
    given.every(lambda value: value >= 1) or _refused(f"{name} < 1 or {name} {nans}")


_MOST_FOR_POISSON = 9.223372006484771e+18


def _mean_of_poisson(given, name, nans):
    given.some(lambda value: value > _MOST_FOR_POISSON) and _refused(f"{name} value too large")
    given.every(lambda value: value >= 0) or _refused(f"{name} < 0 or {name} {nans}")


def _whole(value):
    """A parameter that is an integer for the distribution."""
    if isinstance(value, (int, float, nt.generic)):
        return _int(nt._plain(value))
    if isinstance(value, mu.ndarray) and value.dtype == "d":
        raise TypeError("Cannot cast array data from dtype('float64') to dtype('int64') according to the rule 'safe'")
    return mu.asarray(value, "q")


def _shape_for(size, given):
    """The shape of what is drawn; None stands for a single number."""
    if all([one.is_one for one in given]):
        return None if size is None else mu._sizes(size)
    shapes = [one.shape for one in given]
    if size is None:
        return mu._broadcast_shape([one for one in shapes if one != ()], None)
    shape = mu._sizes(size)
    # The array for the result, whose shape is known to be this one, does not take part in NumPy's message.
    common = mu._broadcast_shape([shape, *[one for one in shapes if one != ()]], None)
    if common != shape:
        raise ValueError(f"Output size {shape} is not compatible with broadcast dimensions of inputs {common}.")
    return shape


def _drawn(kernel, shape, code, *rest):
    """What a kernel writes into new memory, or its single number."""
    if shape is None:
        place = _k.np_random_place()
        kernel(1, place, *rest)
        return nt._loads(place, code)
    made = mu._empty(shape, code)
    kernel(made.size, made._address, *rest)
    return made


def _into(out, size, made):
    if out is None:
        return made
    if size is not None and mu._sizes(size) != out.shape:
        raise ValueError("size must match out.shape when used together")
    out[...] = made
    return out


def _row_shape(size, length):
    """Of rows, each of which is one draw."""
    return (() if size is None else mu._sizes(size)) + (length,)
`;
