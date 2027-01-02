// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `numpy._core.numerictypes`: the types of elements, and the classes of single numbers. */
export const TYPES = `
import _kernels as _k
import _staged
import numpy._core.multiarray as mu

_int, _float, _bool = int, float, bool


def _operator(name, inverts=False):
    if inverts:
        return lambda self, other: getattr(um, name)(other, self)
    return lambda self, other: getattr(um, name)(self, other)


# What arrays and single numbers have in common.
@_staged.value
class _Operators:
    __add__, __radd__ = _operator("add"), _operator("add", True)
    __sub__, __rsub__ = _operator("subtract"), _operator("subtract", True)
    __mul__, __rmul__ = _operator("multiply"), _operator("multiply", True)
    __truediv__, __rtruediv__ = _operator("divide"), _operator("divide", True)
    __floordiv__, __rfloordiv__ = _operator("floor_divide"), _operator("floor_divide", True)
    __mod__, __rmod__ = _operator("remainder"), _operator("remainder", True)
    __pow__, __rpow__ = _operator("power"), _operator("power", True)
    __matmul__, __rmatmul__ = _operator("matmul"), _operator("matmul", True)
    __and__, __rand__ = _operator("bitwise_and"), _operator("bitwise_and", True)
    __or__, __ror__ = _operator("bitwise_or"), _operator("bitwise_or", True)
    __xor__, __rxor__ = _operator("bitwise_xor"), _operator("bitwise_xor", True)
    __lshift__, __rlshift__ = _operator("left_shift"), _operator("left_shift", True)
    __rshift__, __rrshift__ = _operator("right_shift"), _operator("right_shift", True)
    __eq__, __ne__ = _operator("equal"), _operator("not_equal")
    __lt__, __le__ = _operator("less"), _operator("less_equal")
    __gt__, __ge__ = _operator("greater"), _operator("greater_equal")

    def __neg__(self):
        return um.negative(self)

    def __pos__(self):
        return um.positive(self)

    def __abs__(self):
        return um.absolute(self)

    def __invert__(self):
        return um.invert(self)


@_staged.value
class generic(_Operators):
    """A single number, whose value is one of Python's."""

    shape, ndim, size, _is_number, __module__ = (), 0, 1, True, "numpy"

    def __init__(self, value=0):
        self._value = self._python(_plain(value))

    @property
    def dtype(self):
        return dtype(self._code)

    @property
    def itemsize(self):
        return self.dtype.itemsize

    @property
    def T(self):
        return self

    real = T

    def item(self):
        return self._value

    tolist = item

    def __str__(self):
        return str(self._value)

    def __repr__(self):
        return f"np.{self._shown}({self._value})"

    def __format__(self, spec):
        return format(self._value, spec)

    def __bool__(self):
        return self._value != 0

    def __int__(self):
        return int(self._value)

    def __float__(self):
        return _float(self._value)

    def __hash__(self):
        return hash(self._value)

    def __getitem__(self, index):
        assert index == () or index is ..., "an index of a single number is not supported"
        return self if index == () else mu.asarray(self)

    def __getattr__(self, name):
        # A single number has the methods of an array.
        return getattr(mu.asarray(self), name)


class number(generic): pass
class integer(number): pass
class signedinteger(integer): pass
class inexact(number): pass
class floating(inexact): pass
class character(generic): pass


class bool(generic):
    _code, _python, _shown = "?", _bool, "bool"

    def __repr__(self):
        return f"np.{self._value}_"

    def __bool__(self):
        return self._value


class int64(signedinteger):
    _code, _python, _shown = "q", _int, "int64"

    def __index__(self):
        return self._value

    def __round__(self, ndigits=None):
        return self._value if ndigits is None else self.round(ndigits)


class float64(floating):
    _code, _python, _shown, _extends = "d", _float, "float64", _float

    def is_integer(self):
        return self._value % 1 == 0

    def __round__(self, ndigits=None):
        return int(um.rint(self)._value) if ndigits is None else self.round(ndigits)


bool_, int_, intp, longlong, double = bool, int64, int64, int64, float64
ScalarType = [_int, _float, _bool, str, bool, int64, float64]

_CLASSES = {"?": bool, "q": int64, "d": float64}
_NAMES = {
    "?": "?", "bool": "?", "b1": "?",
    "int64": "q", "i8": "q", "int": "q", "q": "q", "l": "q", "<i8": "q",
    "float64": "d", "f8": "d", "float": "d", "d": "d", "double": "d", "<f8": "d",
}


def _plain(value):
    """The number of Python that stands for this one."""
    if isinstance(value, generic):
        return value._value
    return value.item() if isinstance(value, mu.ndarray) else value


@_staged.value
class dtype:
    def __init__(self, type, align=False, copy=False):
        self._code = _code_of(type)

    @property
    def type(self):
        return _CLASSES[self._code]

    @property
    def name(self):
        return self.type._shown

    @property
    def kind(self):
        return {"?": "b", "q": "i", "d": "f"}[self._code]

    @property
    def char(self):
        return {"?": "?", "q": "l", "d": "d"}[self._code]

    @property
    def str(self):
        return {"?": "|b1", "q": "<i8", "d": "<f8"}[self._code]

    @property
    def itemsize(self):
        return 1 if self._code == "?" else 8

    @property
    def _loops(self):
        return {"?": "BOOL", "q": "LONGLONG", "d": "DOUBLE"}[self._code]

    def __str__(self):
        return self.name

    def __repr__(self):
        return f"dtype('{self.name}')"

    def __eq__(self, other):
        code = _code_if_any(other)
        return code is not None and self._code == code

    def __ne__(self, other):
        return not self == other

    def __hash__(self):
        return hash(self._code)


def _code_if_any(type):
    if isinstance(type, dtype):
        return type._code
    if type is None or type is _float:
        return "d"
    if type is _bool:
        return "?"
    if type is _int:
        return "q"
    if isinstance(type, str):
        return _NAMES[type] if type in _NAMES else None
    if isinstance(type, _type) and type in (bool, int64, float64):
        return type._code
    return None


_type = type


def _code_of(type):
    # For NumPy the general classes stand for one of theirs.
    code = "q" if type in (integer, signedinteger) else "d" if type in (floating, inexact, number) else _code_if_any(type)
    assert code is not None, "only the types bool, int64 and float64 are supported"
    return code


def _loads(address, code):
    """The number at an address."""
    if code == "?":
        return _k.np_load_BOOL(address) != 0
    if code == "d":
        return _k.np_load_DOUBLE(address)
    return _whole(_k.np_load_LONGLONG(address))


def _whole(value):
    """The integer that a kernel gives as a float."""
    assert -9007199254740991 <= value <= 9007199254740991, "an integer beyond 2**53 - 1 is not supported outside of an array"
    return int(value)


def issubdtype(arg1, arg2):
    one = arg1 if isinstance(arg1, _type) and issubclass(arg1, generic) else dtype(arg1).type
    two = arg2 if isinstance(arg2, _type) and issubclass(arg2, generic) else dtype(arg2).type
    return issubclass(one, two)


_ORDER = "?qd"
_RANK = {"?": 0, "q": 1, "d": 2}


def _common(codes):
    """The type that holds the values of all of them."""
    return _ORDER[max([_RANK[code] for code in codes])]


def _kind(value):
    """The type of an array, a number or a type."""
    if isinstance(value, (mu.ndarray, generic)):
        return value.dtype._code
    if isinstance(value, _bool):
        return "?"
    if isinstance(value, _int):
        return "q"
    return "d" if isinstance(value, _float) else _code_of(value)


def result_type(*arrays_and_dtypes):
    return dtype(_common([_kind(one) for one in arrays_and_dtypes]))


def promote_types(type1, type2):
    return result_type(dtype(type1), dtype(type2))


import numpy._core.umath as um
`;
