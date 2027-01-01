// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `numpy._core.multiarray`: arrays. For NumPy this is C on objects of Python, here Python on numbers in memory. */
import { CREATION } from "./creation.js";
import { INDEXING } from "./indexing.js";
import { REDUCTIONS } from "./reductions.js";
import { SHAPES } from "./shapes.js";

const HEAD = `# \`is\` holds for two numbers that are surely the same: constants, or the same variable of the program that is left. It
# is decided at compile time, where \`==\` can become code.
import _kernels as _k
import _staged
import math
import operator


class _NoValueType: pass


_NoValue = _NoValueType()
newaxis = None

import numpy._core.numerictypes as nt
from numpy._core.numerictypes import dtype, promote_types, result_type
import numpy._core.umath as um


class AxisError(ValueError, IndexError):
    __module__ = "numpy.exceptions"

    def __init__(self, axis, ndim=None, msg_prefix=None):
        text = axis if ndim is None else f"axis {axis} is out of bounds for array of dimension {ndim}"
        self.args = (text if msg_prefix is None else f"{msg_prefix}: {text}",)


@_staged.value
class _Flags:
    def __init__(self, array):
        self._array = array

    @property
    def c_contiguous(self):
        return self._array._is_contiguous()

    contiguous = c_contiguous

    @property
    def f_contiguous(self):
        return self._array.T._is_contiguous()

    @property
    def writeable(self):
        return self._array._writeable
`;

const NDARRAY = `@_staged.value
class ndarray(_Shaped, _Indexed, _Ordered, _Reduced, nt._Operators):
    """Elements at an address, with a step in bytes for each dimension."""

    __module__, __hash__ = "numpy", None

    def __init__(self, shape, dtype, _address, _strides=None, _storage=None, _writeable=True):
        self.shape = tuple(shape)
        self.dtype = dtype
        self._address = _address
        self._strides = _strides_of(self.shape, dtype.itemsize) if _strides is None else tuple(_strides)
        # The same for all arrays that share elements.
        self._storage = _address if _storage is None else _storage
        self._writeable = _writeable

    def _view(self, shape, strides, address=None):
        address = self._address if address is None else address
        return ndarray(shape, self.dtype, address, strides, self._storage, self._writeable)

    @property
    def strides(self):
        return self._strides

    @property
    def ndim(self):
        return len(self.shape)

    @property
    def size(self):
        return _staged.product(self.shape)

    @property
    def itemsize(self):
        return self.dtype.itemsize

    @property
    def nbytes(self):
        return self.size * self.itemsize

    @property
    def flags(self):
        return _Flags(self)

    @property
    def T(self):
        return self.transpose()

    @property
    def mT(self):
        return self.swapaxes(-1, -2)

    @property
    def real(self):
        return self

    @property
    def flat(self):
        return flatiter(self)

    def _is_contiguous(self):
        wanted = _strides_of(self.shape, self.itemsize)
        return all(size is 1 or stride is step for size, stride, step in zip(self.shape, self._strides, wanted))

    def contiguous(self):
        """The same elements one behind the other: a copy where they are not."""
        return self if self._is_contiguous() else self.copy()

    def _as(self, code):
        return self if self.dtype._code == code else self.astype(code)

    def _apart_from(self, other):
        """A copy if a change of \`other\` could change elements that are read only later."""
        same = self._address is other._address and self._strides == other._strides and self.shape == other.shape
        return self if same or _staged.apart(self._storage, other._storage) else self.copy()

    def _require_writeable(self, text="assignment destination is read-only"):
        if not self._writeable:
            raise ValueError(text)

    def _copy_from(self, source):
        """Fill it with the elements of \`source\`, whose shape fits and whose type may be another one."""
        kernel = getattr(_k, f"np_copy_{source.dtype._loops}_{self.dtype._loops}")
        _over(kernel, self.shape, [self, source._apart_from(self)._expanded(self.shape)])
        return self

    def _expanded(self, shape):
        """Seen with a shape that it is broadcast to."""
        missing = len(shape) - self.ndim
        if missing == 0 and all([size is wanted for size, wanted in zip(self.shape, shape)]):
            return self
        strides = [0] * missing + [
            0 if size is 1 and wanted is not 1 else stride
            for size, stride, wanted in zip(self.shape, self._strides, shape[missing:])
        ]
        return self._view(shape, strides)

    def copy(self, order="C"):
        _require_rows(order)
        return _empty(self.shape, self.dtype)._copy_from(self)

    def astype(self, dtype, order="K", casting="unsafe", subok=True, copy=True):
        code = nt.dtype(dtype)._code
        if code == self.dtype._code and not copy:
            return self
        return _empty(self.shape, code)._copy_from(self)

    def fill(self, value):
        self[...] = value

    def view(self, dtype=None):
        assert dtype is None or nt.dtype(dtype) == self.dtype, "a view with another type is not supported"
        return self._view(self.shape, self._strides)

    # Its text

    def __str__(self):
        return array2string(self) if self.ndim else str(self[()])

    def __format__(self, spec):
        if self.ndim == 0:
            return format(self._one(), spec)
        if spec:
            raise TypeError("unsupported format string passed to numpy.ndarray.__format__")
        return str(self)

    def __repr__(self):
        lines = array2string(self, separator=", ", prefix="array(", suffix=")")
        shape = f", shape={self.shape}"
        if self.size == 0:
            extras = f"{shape if self.shape != (0,) else ''}, dtype={self.dtype.name}"
        else:
            extras = shape if self.size > _options["threshold"] else ""
        return f"array({lines}{extras})"
`;

const PRODUCTS_AND_TEXTS = `# Products

def _matmul(one, two):
    if one.ndim == 0 or two.ndim == 0:
        place = 0 if one.ndim == 0 else 1
        raise ValueError(f"matmul: Input operand {place} does not have enough dimensions (has 0, gufunc core with signature (n?,k),(k,m?)->(n?,m?) requires 1)")
    left = one if one.ndim > 1 else one[None, :]
    right = two if two.ndim > 1 else two[:, None]
    rows, inner = left.shape[-2:]
    other, columns = right.shape[-2:]
    if inner is not other and inner != other:
        raise ValueError(f"matmul: Input operand 1 has a mismatch in its core dimension 0, with gufunc signature (n?,k),(k,m?)->(n?,m?) (size {other} is different from {inner})")
    code = nt._common([one.dtype._code, two.dtype._code])
    batch = _broadcast_shape([left.shape[:-2], right.shape[:-2]])
    left = left._as(code)._expanded(batch + (rows, inner)).contiguous()
    right = right._as(code)._expanded(batch + (inner, columns)).contiguous()
    made = _empty(batch + (rows, columns), code)
    kernel = getattr(_k, f"np_matmul_{made.dtype._loops}")
    size = made.itemsize
    for part in range(_staged.product(batch)):
        kernel(
            made._address + part * rows * columns * size,
            left._address + part * rows * inner * size,
            right._address + part * inner * columns * size,
            rows, inner, columns,
        )
    shape = batch + ((rows,) if one.ndim > 1 else ()) + ((columns,) if two.ndim > 1 else ())
    made = made.reshape(shape)
    return made if made.ndim else made[()]


def dot(a, b, out=None):
    a, b = asarray(a), asarray(b)
    if a.ndim == 0 or b.ndim == 0:
        return um.multiply(a, b, out=out)
    assert b.ndim <= 2, "dot with a second array of more than two dimensions is not supported"
    place = b.ndim - 2 if b.ndim > 1 else 0
    if a.shape[-1] is not b.shape[place] and a.shape[-1] != b.shape[place]:
        raise ValueError(f"shapes {_shown(a.shape)} and {_shown(b.shape)} not aligned: {a.shape[-1]} (dim {a.ndim - 1}) != {b.shape[place]} (dim {place})")
    return um.matmul(a, b, out=out)


def inner(a, b):
    a, b = asarray(a), asarray(b)
    return um.multiply(a, b) if a.ndim == 0 or b.ndim == 0 else dot(a, b if b.ndim == 1 else b.swapaxes(-1, -2))


def vdot(a, b):
    return dot(asarray(a).ravel(), asarray(b).ravel())


# Texts

_options = {"precision": 8, "threshold": 1000, "edgeitems": 3, "linewidth": 75, "suppress": False}


_ASCII = "".join([chr(code) for code in range(128)])


def _text_at(address, length):
    made = ""
    for index in range(length):
        made += _ASCII[_k.byte(address + index)]
    return made


def set_printoptions(precision=None, threshold=None, edgeitems=None, linewidth=None, suppress=None):
    given = {"precision": precision, "threshold": threshold, "edgeitems": edgeitems, "linewidth": linewidth, "suppress": suppress}
    for name, value in given.items():
        if value is not None:
            _options[name] = value


def get_printoptions():
    return dict(_options)


class printoptions:
    def __init__(self, **options):
        self._given, self._before = options, get_printoptions()

    def __enter__(self):
        set_printoptions(**self._given)
        return get_printoptions()

    def __exit__(self, *_):
        set_printoptions(**self._before)


def array2string(a, max_line_width=None, precision=None, suppress_small=None, separator=" ", prefix="", *, suffix="", threshold=None, edgeitems=None):
    assert separator in (" ", ", "), "this separator is not supported"
    a = asarray(a)
    if a.size is 0:
        return "[]"
    options = _options
    most = options["threshold"] if threshold is None else threshold
    length = _k.np_text_length(
        a._address, a.ndim, _TEXT_KINDS[a.dtype._code],
        options["precision"] if precision is None else precision,
        options["suppress"] if suppress_small is None else suppress_small,
        most if most < 2147483647 else 2147483647,
        options["edgeitems"] if edgeitems is None else edgeitems,
        (options["linewidth"] if max_line_width is None else max_line_width) - len(suffix),
        len(prefix), separator == ", ",
        *_four(a.shape, 1), *_four(a._strides),
    )
    address = _k.allocate(length // 4 + 1)
    _k.np_text(address)
    return _text_at(address, length)


_TEXT_KINDS = {"?": 0, "q": 1, "d": 2}


_IN_LOOPS = ndarray


def _begin_loop():
    return _k.mark()


def _settle(start, arrays):
    """Move the arrays that go on to the start of a loop's memory, and give the rest back."""
    arrays = [one.contiguous() for one in arrays]
    if len(arrays) > 1:
        # One may lie where another one goes to.
        arrays = [one.copy() for one in arrays]
    settled, end = [], start
    for one in arrays:
        units = one.size * 2 if one.itemsize == 8 else (one.size + 7) // 8 * 2
        _k.move(end, one._address, units)
        settled.append(ndarray(one.shape, one.dtype, end))
        end = end + 4 * units
    _k.reset(end)
    return settled


import numpy._core._methods as _methods
`;

export const ARRAYS = [HEAD, SHAPES, INDEXING, REDUCTIONS, NDARRAY, CREATION, PRODUCTS_AND_TEXTS].join("\n\n");
