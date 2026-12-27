// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `numpy._core.umath`: the functions that work element by element, on NumPy's own loops. */
export const UMATH = `
import _kernels as _k
import _staged
import numpy._core.multiarray as mu
import numpy._core.numerictypes as nt

_NoValue = mu._NoValue


def _type_error(reported):
    """NumPy names its exceptions after their base, except where an error is reported."""
    class UFuncTypeError(TypeError):
        __module__, __qualname__ = "numpy._core._exceptions", reported
    return UFuncTypeError


_UFuncNoLoopError, _UFuncOutputCastingError = _type_error("_UFuncNoLoopError"), _type_error("_UFuncOutputCastingError")


_NO_LOOP = "ufunc '{}' not supported for the input types, and the inputs could not be safely coerced to any supported types according to the casting rule ''safe''"
_NO_SUBTRACT = "numpy boolean subtract, the \`-\` operator, is not supported, use the bitwise_xor, the \`^\` operator, or the logical_xor function instead."
_NO_NEGATIVE = "The numpy boolean negative, the \`-\` operator, is not supported, use the \`~\` operator or the logical_not function instead."

_NO_BOOL = "ufunc '{}' did not contain a loop with signature matching types [] -> None"
_BOOLS = ("<class 'numpy.dtypes.BoolDType'>", "(<class 'numpy.dtypes.BoolDType'>, <class 'numpy.dtypes.BoolDType'>)")
# Of these the result for truth values has a type that is supported.
_TAKES_BOOL = ("divide", "float_power", "isnan", "isinf", "isfinite", "signbit")

_ORDER = "?qd"
_RANK = {"?": 0, "q": 1, "d": 2}


def _within(shape, wanted):
    return len(shape) <= len(wanted) and all(
        one is 1 or one is other for one, other in zip(reversed(shape), reversed(wanted))
    )


@_staged.value
class ufunc:
    """\`loops\` says for each type of the inputs which loop runs, and what type its result has."""

    def __init__(self, name, nin, loops, identity=None):
        self.__name__, self.nin, self._loops, self.identity = name, nin, loops, identity

    nout = 1

    @property
    def nargs(self):
        return self.nin + 1

    def __repr__(self):
        return f"<ufunc '{self.__name__}'>"

    def _loop(self, code):
        """The type that the inputs become, the loop and the type of its result."""
        is_bool = code == "?" and self._loops[0][0] != "?"
        if is_bool and self.__name__ in ("subtract", "negative"):
            raise TypeError(_NO_SUBTRACT if self.nin == 2 else _NO_NEGATIVE)
        if is_bool and self.__name__ in ("positive", "sign", "gcd", "lcm"):
            raise _UFuncNoLoopError(_NO_BOOL.replace("{}", self.__name__).replace("[]", _BOOLS[self.nin - 1]))
        assert not is_bool or self.__name__ in _TAKES_BOOL, "for truth values NumPy gives numbers of 8 or 16 bits here, which are not supported"
        for wanted in _ORDER[_RANK[code]:]:
            for loop in self._loops:
                if loop[0] == wanted:
                    return loop
        raise TypeError(_NO_LOOP.replace("{}", self.__name__))

    def __call__(self, *args, out=None, where=True, casting="same_kind", order="K", dtype=None, subok=True):
        assert where is True, "where= is not supported here"
        if not self.nin <= len(args) <= self.nin + 1:
            raise TypeError(
                f"{self.__name__}() takes from {self.nin} to {self.nin + 1} positional arguments but {len(args)} were given"
            )
        if len(args) > self.nin:
            args, out = args[:self.nin], args[self.nin]
        if isinstance(out, tuple):
            out, = out
        gives_array, out = out is ..., None if out is ... else out
        args = [one if isinstance(one, (nt.generic, int, float, mu.ndarray)) else mu.asarray(one) for one in args]
        code, loop, result = self._loop(nt.dtype(dtype)._code if dtype is not None else nt._common([nt._kind(one) for one in args]))
        if out is None and not gives_array and not any(isinstance(one, mu.ndarray) for one in args):
            return self._of_numbers(loop, code, result, [nt._CLASSES[code]._python(nt._plain(one)) for one in args])
        arrays = [mu.asarray(one)._as(code) for one in args]
        shape = mu._broadcast_shape([one.shape for one in arrays])
        if out is None:
            made = self._run(loop, mu._empty(shape, result), shape, arrays)
            return made if made.ndim or gives_array else made[()]
        assert isinstance(out, mu.ndarray), "out= needs an array"
        if not _within(shape, out.shape):
            raise ValueError(f"non-broadcastable output operand with shape {mu._shown(out.shape)} doesn't match the broadcast shape {mu._shown(shape)}")
        if casting != "unsafe" and _RANK[result] > _RANK[out.dtype._code]:
            raise _UFuncOutputCastingError(
                f"Cannot cast ufunc '{self.__name__}' output from {nt.dtype(result)!r} to {out.dtype!r} with casting rule '{casting}'"
            )
        out._require_writeable("output array is read-only")
        if result != out.dtype._code:
            out._copy_from(self._run(loop, mu._empty(shape, result), shape, arrays))
            return out
        arrays = [one._apart_from(out) for one in arrays]
        return self._run(loop, out, out.shape, arrays)

    def _run(self, loop, made, shape, arrays):
        mu._over(getattr(_k, loop), shape, [made, *[one._expanded(shape) for one in arrays]])
        if self.__name__ == "power" and loop[0] == "L" and _k.np_failed():
            raise ValueError("Integers to negative integer powers are not allowed.")
        return made

    def _of_numbers(self, loop, code, result, values):
        kind = nt._CLASSES[result]
        if self.__name__ in _DIRECT and code != "?":
            value = _DIRECT[self.__name__](*values)
            if result == "q":
                assert -9007199254740991 <= value <= 9007199254740991, "an integer beyond 2**53 - 1 is not supported outside of an array"
            return kind(value)
        value = getattr(_k, "np_one_" + loop)(*values)
        if self.__name__ == "power" and code == "q" and _k.np_failed():
            raise ValueError("Integers to negative integer powers are not allowed.")
        return kind(value != 0 if result == "?" else nt._whole(value) if result == "q" else value)

    def reduce(self, array, axis=0, dtype=None, out=None, keepdims=False, initial=_NoValue, where=True):
        assert self.nin == 2 and self.__name__ in _REDUCED, "this reduction is not supported"
        assert where is True, "where= is not supported here"
        array = mu.asanyarray(array)
        axes = range(array.ndim) if axis is None else mu.normalize_axis_tuple(axis, array.ndim)
        keepdims = bool(keepdims)
        if dtype is not None:
            array = array._as(nt.dtype(dtype)._code)
        elif self.__name__ in ("logical_and", "logical_or"):
            array = array._as("?")
        elif self.__name__ in ("add", "multiply") and array.dtype._code == "?":
            array = array._as("q")
        code, loop, result = self._loop(array.dtype._code)
        shape = tuple([1 if place in axes else size for place, size in enumerate(array.shape)])
        made = mu._empty(shape, result)
        start = self.identity if initial is _NoValue or initial is None else initial
        if start is not None:
            made.fill(start)
        else:
            if _staged.product([array.shape[place] for place in axes]) == 0:
                raise ValueError(f"zero-size array to reduction operation {self.__name__} which has no identity")
            made._copy_from(array[tuple([slice(0, 1) if place in axes else slice(None) for place in range(array.ndim)])])
        total = made._view(array.shape, [0 if place in axes else stride for place, stride in enumerate(made._strides)])
        mu._over(getattr(_k, loop), array.shape, [total, total, array])
        if not keepdims:
            left = [place for place in range(array.ndim) if place not in axes]
            made = made._view([made.shape[place] for place in left], [made._strides[place] for place in left])
        if out is not None:
            if out.shape != made.shape:
                raise ValueError(f"output parameter for reduction operation {self.__name__} has the wrong number of dimensions: Found {out.ndim} but expected {made.ndim}")
            return out._copy_from(made)
        return made if made.ndim else made[()]

    def accumulate(self, array, axis=0, dtype=None, out=None):
        assert self.__name__ in ("add", "multiply", "maximum", "minimum"), "this accumulation is not supported"
        array = mu.asanyarray(array)
        code = nt.dtype(dtype)._code if dtype is not None else array.dtype._code
        array = array._as("q" if code == "?" else code)
        axis = mu.normalize_axis_index(axis, array.ndim)
        rows = array._with_last(axis).contiguous()
        made = mu._empty(rows.shape, rows.dtype)
        kernel = getattr(_k, f"np_running_{array.dtype._loops}_{self.__name__}")
        kernel(made._address, rows._address, _staged.product(rows.shape[:-1]), rows.shape[-1])
        made = made._with_last(axis, True)
        return made if out is None else out._copy_from(made)

    def outer(self, a, b, out=None, dtype=None):
        a, b = mu.asanyarray(a), mu.asanyarray(b)
        return self(a.reshape(a.shape + (1,) * b.ndim), b, out=out, dtype=dtype)


# With numbers of Python the program needs no loop.
_DIRECT = {
    "add": lambda a, b: a + b,
    "subtract": lambda a, b: a - b,
    "multiply": lambda a, b: a * b,
    "equal": lambda a, b: a == b,
    "not_equal": lambda a, b: a != b,
    "less": lambda a, b: a < b,
    "less_equal": lambda a, b: a <= b,
    "greater": lambda a, b: a > b,
    "greater_equal": lambda a, b: a >= b,
}
_REDUCED = ("add", "multiply", "maximum", "minimum", "logical_and", "logical_or")


def _loops(types, name, result=None, **others):
    """Loops for the types, whose name follows from their own one; or for truth values another one."""
    found = [(code, others["bools"], result or "?") for code in types if code == "?" and "bools" in others]
    return tuple(found + [
        (code, f"{nt.dtype(code)._loops}_{name}", result or code) for code in types if code != "?" or "bools" not in others
    ])


def _two(name, types, identity=None, result=None, loop=None, **others):
    return ufunc(name, 2, _loops(types, loop or name, result, **others), identity)


def _one(name, types, result=None, loop=None, **others):
    return ufunc(name, 1, _loops(types, loop or name, result, **others))


add = _two("add", "?qd", 0, bools="BOOL_logical_or")
subtract = _two("subtract", "qd")
multiply = _two("multiply", "?qd", 1, bools="BOOL_logical_and")
divide = true_divide = _two("divide", "d")
floor_divide = ufunc("floor_divide", 2, (("q", "LONGLONG_divide", "q"), ("d", "DOUBLE_floor_divide", "d")))
remainder = mod = _two("remainder", "qd")
power = pow = _two("power", "qd")
float_power = _two("float_power", "d", loop="power")
maximum = _two("maximum", "?qd", bools="BOOL_logical_or")
minimum = _two("minimum", "?qd", bools="BOOL_logical_and")
fmax = ufunc("fmax", 2, (("?", "BOOL_logical_or", "?"), ("q", "LONGLONG_maximum", "q"), ("d", "DOUBLE_fmax", "d")))
fmin = ufunc("fmin", 2, (("?", "BOOL_logical_and", "?"), ("q", "LONGLONG_minimum", "q"), ("d", "DOUBLE_fmin", "d")))
equal, not_equal, less, less_equal, greater, greater_equal = [
    _two(name, "?qd", None, "?") for name in ("equal", "not_equal", "less", "less_equal", "greater", "greater_equal")
]
logical_and = _two("logical_and", "?qd", True, "?")
logical_or = _two("logical_or", "?qd", False, "?")
logical_xor = _two("logical_xor", "?qd", False, "?", bools="BOOL_not_equal")
bitwise_and = _two("bitwise_and", "?q", bools="BOOL_logical_and")
bitwise_or = _two("bitwise_or", "?q", bools="BOOL_logical_or")
bitwise_xor = _two("bitwise_xor", "?q", bools="BOOL_not_equal")
left_shift, right_shift, gcd, lcm = [_two(name, "q") for name in ("left_shift", "right_shift", "gcd", "lcm")]
arctan2 = atan2 = _two("arctan2", "d")
copysign, hypot, logaddexp = [_two(name, "d") for name in ("copysign", "hypot", "logaddexp")]

negative = _one("negative", "qd")
positive = _one("positive", "qd")
absolute = abs = _one("absolute", "?qd")
conjugate = conj = _one("conjugate", "qd", loop="positive")
sign = _one("sign", "qd")
square = _one("square", "qd")
reciprocal = _one("reciprocal", "qd")
invert = bitwise_not = bitwise_invert = _one("invert", "?q", bools="BOOL_logical_not")
logical_not = _one("logical_not", "?qd", "?")
sqrt, cbrt, exp, exp2, expm1, log, log2, log10, log1p = [
    _one(name, "d") for name in ("sqrt", "cbrt", "exp", "exp2", "expm1", "log", "log2", "log10", "log1p")
]
sin, cos, tan, arcsin, arccos, arctan, sinh, cosh, tanh, arcsinh, arccosh, arctanh = [
    _one(name, "d")
    for name in (
        "sin", "cos", "tan", "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "arcsinh", "arccosh", "arctanh",
    )
]
asin, acos, atan, asinh, acosh, atanh = arcsin, arccos, arctan, arcsinh, arccosh, arctanh
rint, deg2rad, rad2deg = [_one(name, "d") for name in ("rint", "deg2rad", "rad2deg")]
radians, degrees = deg2rad, rad2deg
# Integers stay what they are.
floor, ceil, trunc = [
    ufunc(name, 1, (("?", "BOOL_absolute", "?"), ("q", "LONGLONG_positive", "q"), ("d", f"DOUBLE_{name}", "d")))
    for name in ("floor", "ceil", "trunc")
]
isnan, isinf, isfinite, signbit = [_one(name, "d", "?") for name in ("isnan", "isinf", "isfinite", "signbit")]


@_staged.value
class _Matmul(ufunc):
    def __call__(self, x1, x2, out=None, dtype=None):
        made = mu._matmul(mu.asanyarray(x1), mu.asanyarray(x2))
        return made if out is None else out._copy_from(made)


matmul = _Matmul("matmul", 2, ())


def clip(a, min, max, out=None, casting="same_kind", dtype=None):
    return minimum(maximum(a, min, dtype=dtype), max, out=out, dtype=dtype)
`;
