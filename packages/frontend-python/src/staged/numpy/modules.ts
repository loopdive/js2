// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The modules with NumPy's own Python functions. In front of each stand the names that its file imports, and for some
 * functions of C a form that keeps sizes and axes known at compile time.
 */
import * as sources from "./generated/sources.js";

/** What several of NumPy's files import. */
const COMMON = `
import builtins
import math
import operator
import numpy as np
import numpy._core.multiarray as multiarray
import numpy._core.numerictypes as nt
import numpy._core.umath as um
from numpy._core.multiarray import (
    _NoValue, AxisError, arange, array, asanyarray, asarray, broadcast, broadcast_arrays, broadcast_to, concatenate,
    dot, empty, empty_like, ndarray, newaxis, normalize_axis_index, where, zeros,
)
from numpy._core.numerictypes import promote_types, result_type
from numpy._core.umath import (
    absolute, add, equal, floor, greater_equal, isfinite, isnan, less_equal, matmul, multiply, not_equal, sqrt, subtract,
)

mu = multiarray


# NumPy's class for matrices, and Python's complex numbers: no value here belongs to them.
class matrix: pass
class complex: pass


def geterr():
    return {"divide": "warn", "over": "warn", "under": "ignore", "invalid": "warn"}


class errstate:
    # Nothing is reported here, so there is nothing to set.
    def __init__(self, **kinds): pass
    def __enter__(self): return self
    def __exit__(self, *_): return None


class warnings:
    @staticmethod
    def warn(message, category=None, stacklevel=1):
        """NumPy's warnings go to the error output, which programs here do not have."""


class _array_converter:
    def __init__(self, *values):
        self._values = tuple([asarray(value) for value in values])

    def as_arrays(self, subok=True, pyscalars=None):
        return self._values

    def result_type(self, *others, ensure_inexact=False):
        return result_type(*self._values, *others, *((1.0,) if ensure_inexact else ()))

    def wrap(self, made, to_scalar=None):
        return made


class _Sizes:
    """Numbers known at compile time where NumPy's function uses an array of them."""

    def __init__(self, values):
        self._values = values

    def cumsum(self):
        total, sums = 0, []
        for value in self._values:
            total += value
            sums.append(total)
        return sums
`;

/** Under which name each file is a module, and what it needs besides. */
const FILES: readonly (readonly [string, string, string])[] = [
  [
    "numpy._core._methods",
    `
umr_maximum, umr_minimum, umr_sum = um.maximum.reduce, um.minimum.reduce, um.add.reduce
umr_prod, umr_any, umr_all = um.multiply.reduce, um.logical_or.reduce, um.logical_and.reduce
bool_dt = nt.dtype("bool")


class _complex_to_float:
    @staticmethod
    def get(dtype):
        return None


class np:
    @staticmethod
    def iinfo(dtype):
        return _Whole


class _Whole:
    min, max = -9223372036854775808.0, 9223372036854775807.0


nt.float16 = nt.character
`,
    sources.METHODS,
  ],
  [
    "numpy._core.fromnumeric",
    `
import numpy._core._methods as _methods

np = multiarray
np.matrix, np.add, np.multiply = matrix, um.add, um.multiply
np.maximum, np.minimum = um.maximum, um.minimum
np.logical_or, np.logical_and = um.logical_or, um.logical_and


class _gentype: pass


def _wrapfunc(obj, method, *args, **kwds):
    # Other values than arrays have no such method, or one that is not meant.
    return getattr(obj if isinstance(obj, (ndarray, nt.generic)) else asarray(obj), method)(*args, **kwds)
`,
    sources.FROMNUMERIC,
  ],
  [
    "numpy._core.shape_base",
    `
import numpy._core.multiarray as _nx
`,
    sources.SHAPE_BASE,
  ],
  [
    "numpy._core.numeric",
    `
import itertools
import numpy._core.shape_base as shape_base
from numpy._core.fromnumeric import all, nonzero, transpose
from numpy._core.numerictypes import ScalarType, generic

abs = absolute


class numbers:
    Number = (int, float)


def _dtype_cannot_hold_nan(dtype):
    return dtype.kind != "f"
`,
    sources.NUMERIC,
  ],
  [
    "numpy._core.function_base",
    `
import numpy._core.numeric as _numeric
import numpy._core.fromnumeric as _fromnumeric
from numpy._core.fromnumeric import ndim

nan = math.nan


class _nx:
    """The names of several modules."""
    dtype, integer, issubdtype = nt.dtype, nt.integer, nt.issubdtype
    arange, asanyarray, zeros, floor, power = arange, asanyarray, zeros, um.floor, um.power
    sign, log10, any = um.sign, um.log10, _fromnumeric.any
    isscalar, moveaxis = _numeric.isscalar, _numeric.moveaxis


def type(dt):
    # The class of a type stands for the type itself.
    return dt
`,
    sources.FUNCTION_BASE,
  ],
  [
    "numpy.lib._function_base_impl",
    `
import numpy._core.numeric as _nx
from numpy._core.fromnumeric import any, ravel, sum, transpose
from numpy.lib._twodim_base_impl import diag


def arange(start, stop):
    # Of axes, which have to be known.
    return list(range(start, stop))
`,
    sources.FUNCTION_BASE_IMPL,
  ],
  [
    "numpy.lib._shape_base_impl",
    `
from numpy._core.fromnumeric import ndim as _ndim, reshape, swapaxes as _swapaxes
from numpy._core.numeric import normalize_axis_tuple
from numpy._core.shape_base import atleast_3d


class _nx:
    ndarray, concatenate, swapaxes, intp, ndim = ndarray, concatenate, _swapaxes, nt.intp, _ndim

    @staticmethod
    def array(values, dtype=None, **others):
        return _Sizes(values) if dtype is nt.intp else array(values, dtype, **others)

    @staticmethod
    def multiply(one, two, subok=True):
        return tuple([a * b for a, b in zip(one, two)]) if isinstance(one, tuple) else um.multiply(one, two)
`,
    sources.SHAPE_BASE_IMPL,
  ],
  [
    "numpy.lib._twodim_base_impl",
    `
from numpy._core.fromnumeric import diagonal
from numpy._core.numerictypes import int64, intp


def _min_int(low, high):
    # NumPy saves memory with smaller integers for a moment.
    return int64
`,
    sources.TWODIM_BASE_IMPL,
  ],
];

/** The functions that a file of NumPy defines. */
const definedIn = (source: string): readonly string[] =>
  Array.from(source.matchAll(/^def ([a-zA-Z]\w*)/gm), ([, name]) => name!);

const importOf = (module: string, names: readonly string[]): string =>
  `from ${module} import (\n    ${names.join(", ")},\n)`;

const NUMPY = `
import math

${importOf(
  "numpy._core.multiarray",
  `AxisError arange array array2string asanyarray asarray ascontiguousarray broadcast broadcast_arrays broadcast_shapes
  broadcast_to concatenate copyto dot empty empty_like flatiter fromiter get_printoptions inner ndarray newaxis
  printoptions set_printoptions vdot where zeros _NoValue`.split(/\s+/),
)}
${importOf(
  "numpy._core.numerictypes",
  `bool bool_ double dtype float64 floating generic inexact int64 int_ integer intp issubdtype longlong number
  promote_types result_type signedinteger character`.split(/\s+/),
)}
${importOf(
  "numpy._core.umath",
  `ufunc add subtract multiply divide true_divide floor_divide remainder mod power pow float_power maximum minimum fmax
  fmin equal not_equal less less_equal greater greater_equal logical_and logical_or logical_xor bitwise_and bitwise_or
  bitwise_xor left_shift right_shift gcd lcm arctan2 atan2 copysign hypot logaddexp negative positive absolute abs
  conjugate conj sign square reciprocal invert bitwise_not bitwise_invert logical_not sqrt cbrt exp exp2 expm1 log log2 log10 log1p
  sin cos tan arcsin arccos arctan sinh cosh tanh arcsinh arccosh arctanh asin acos atan asinh acosh atanh rint deg2rad
  rad2deg radians degrees floor ceil trunc isnan isinf isfinite signbit matmul`.split(/\s+/),
)}

pi, e, inf, nan, euler_gamma = math.pi, math.e, math.inf, math.nan, 0.5772156649015329
concat = concatenate
__version__ = "2.5.3"


class _Index:
    def __init__(self, is_tuple):
        self._is_tuple = is_tuple

    def __getitem__(self, index):
        return (index,) if self._is_tuple and not isinstance(index, tuple) else index


index_exp, s_ = _Index(True), _Index(False)


${FILES.filter(([module]) => module !== "numpy._core._methods")
  .map(([module, , source]) => importOf(module, definedIn(source)))
  .join("\n")}
from numpy._core.numeric import errstate, geterr
permute_dims = transpose
`;

export const MODULES: readonly (readonly [string, string])[] = [
  ["numpy", NUMPY],
  ["numpy._core", ""],
  ["numpy.lib", ""],
  ...FILES.map(([module, before, source]) => [module, COMMON + before + "\n\n" + source] as const),
];
