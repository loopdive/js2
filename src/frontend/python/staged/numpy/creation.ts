// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Part of `numpy._core.multiarray`: arrays made of other values. */
export const CREATION = `# Arrays from other values

def _require_rows(order):
    assert order in (None, "C", "A", "K"), "only the order 'C' is supported"


def asarray(a, dtype=None, order=None, *, device=None, copy=None, like=None):
    return array(a, dtype, copy=copy, order=order)


def asanyarray(a, dtype=None, order=None, **others):
    return array(a, dtype, copy=None, order=order)


def ascontiguousarray(a, dtype=None):
    return atleast_one(asarray(a, dtype)).contiguous()


def atleast_one(a):
    return a if a.ndim else a.reshape(1)


def _is_row(value):
    return isinstance(value, (list, tuple, range))


def _shape_of(rows, depth=0):
    """The shape of lists in lists, whose innermost values can be arrays."""
    if not _is_row(rows):
        return rows.shape if isinstance(rows, ndarray) else ()
    if _staged.element(rows) is not None:
        return (len(rows),)
    shapes = [_shape_of(row) for row in rows]
    if any([shape != shapes[0] for shape in shapes]):
        common = 0
        while all([len(shape) > common and shape[common] == shapes[0][common] for shape in shapes]):
            common += 1
        raise _Uneven((len(rows),) + shapes[0][:common])
    return (len(rows),) + (shapes[0] if shapes else ())


class _Uneven(Exception):
    def __init__(self, shape):
        self.shape = shape


def _codes(values):
    if not _is_row(values):
        assert isinstance(values, (ndarray, nt.generic, int, float)), "an array of these values is not supported"
        return [nt._kind(values)]
    kind = _staged.element(values)
    if kind is not None:
        return [nt._code_of(kind)]
    return [code for value in values for code in _codes(value)]


def _fill_from(place, values):
    if _is_row(values):
        for index in range(len(values)):
            row = place._view(place.shape[1:], place._strides[1:], place._address + index * place._strides[0])
            _fill_from(row, values[index])
    elif isinstance(values, ndarray):
        place._copy_from(values)
    else:
        _stores(place, values)


def array(object, dtype=None, *, copy=True, order="K", subok=False, ndmin=0, ndmax=0, like=None):
    _require_rows(order)
    if isinstance(object, flatiter):
        object = object.copy()
    if isinstance(object, ndarray):
        made = object
        if dtype is not None and nt.dtype(dtype) != object.dtype:
            made = object.astype(dtype)
        elif copy:
            made = object.copy()
    else:
        if copy is False:
            raise ValueError("Unable to avoid copy while creating an array as requested.\\nIf using \`np.array(obj, copy=False)\` replace it with \`np.asarray(obj)\` to allow a copy when needed (no behavior change in NumPy 1.x).\\nFor more details, see https://numpy.org/devdocs/numpy_2_0_migration_guide.html#adapting-to-changes-in-the-copy-keyword.")
        assert _is_row(object) or isinstance(object, (int, float, nt.generic)), "an array of this value is not supported"
        try:
            shape = _shape_of(object)
        except _Uneven as error:
            shape = error.shape
            raise ValueError(f"setting an array element with a sequence. The requested array has an inhomogeneous shape after {len(shape)} dimensions. The detected shape was {shape} + inhomogeneous part.")
        codes = _codes(object)
        made = _empty(shape, dtype if dtype is not None else nt._common(codes) if codes else "d")
        _fill_from(made, object)
    return made if made.ndim >= ndmin else made.reshape((1,) * (ndmin - made.ndim) + made.shape)


def _sizes(shape):
    sizes = tuple([operator.index(size) for size in (shape if _is_row(shape) else (shape,))])
    if any([size < 0 for size in sizes]):
        raise ValueError("negative dimensions are not allowed")
    return sizes


def empty(shape, dtype=None, order="C", *, device=None, like=None):
    # NumPy leaves what was there before; no program can count on it.
    return zeros(shape, dtype, order)


def zeros(shape, dtype=None, order="C", *, device=None, like=None):
    _require_rows(order)
    made = _empty(_sizes(shape), dtype)
    made.fill(0)
    return made


def empty_like(prototype, dtype=None, order="K", subok=True, shape=None, *, device=None):
    _require_rows(order)
    prototype = asanyarray(prototype)
    return empty(prototype.shape if shape is None else shape, prototype.dtype if dtype is None else dtype)


def arange(start, stop=None, step=None, dtype=None, *, device=None, like=None):
    if stop is None:
        start, stop = 0, start
    values = [nt._plain(value) for value in (start, stop, 1 if step is None else step)]
    code = nt._common([*[nt._kind(value) for value in values], "q"]) if dtype is None else nt.dtype(dtype)._code
    assert code != "?", "arange of truth values is not supported"
    start, stop, step = values
    if step is 0:
        raise ZeroDivisionError("division by zero")
    if any([isinstance(value, float) for value in values]):
        length = math.ceil((stop - start) / step)
    elif step is 1:
        length = stop - start
    else:
        assert _staged.is_constant(step), "a step that is known only at run time is not supported"
        length = (stop - start + step - 1) // step if step > 0 else (start - stop - step - 1) // -step
    made = _empty((max(length, 0),), code)
    second = start + step
    if code == "q":
        start, second = int(start), int(second)
    getattr(_k, f"np_fill_{made.dtype._loops}")(made._address, start, second, made.shape[0])
    return made


def fromiter(iter, dtype, count=-1):
    return array([one for one in iter], dtype)


def copyto(dst, src, casting="same_kind", where=True):
    dst._require_writeable()
    source = asarray(src)
    if casting != "unsafe" and not isinstance(src, (int, float)) and nt._RANK[source.dtype._code] > nt._RANK[dst.dtype._code]:
        raise TypeError(f"Cannot cast array data from {source.dtype!r} to {dst.dtype!r} according to the rule '{casting}'")
    source = _fitting(source, dst.shape)
    dst._copy_from(source if where is True else globals_where(where, source._as(dst.dtype._code), dst))


def where(condition, x=_NoValue, y=_NoValue):
    if x is _NoValue and y is _NoValue:
        return asarray(condition).nonzero()
    if x is _NoValue or y is _NoValue:
        raise ValueError("either both or neither of x and y should be given")
    condition, x, y = asarray(condition)._as("?"), asarray(x), asarray(y)
    code = nt._common([x.dtype._code, y.dtype._code])
    x, y = x._as(code), y._as(code)
    shape = _broadcast_shape([condition.shape, x.shape, y.shape])
    made = _empty(shape, code)
    _over(_k.np_where_BYTE if code == "?" else _k.np_where_WORD, shape, [made, *[one._expanded(shape) for one in (condition, x, y)]])
    return made


globals_where = where


def count_nonzero(a):
    array = asarray(a)._as("?").contiguous()
    return _k.np_count(array._address, array.size)


def concatenate(arrays, axis=0, out=None, *, dtype=None, casting="same_kind"):
    arrays = [asarray(one) for one in arrays]
    if len(arrays) == 0:
        raise ValueError("need at least one array to concatenate")
    if axis is None:
        arrays, axis = [one.ravel() for one in arrays], 0
    first = arrays[0]
    if any([one.ndim == 0 for one in arrays]):
        raise ValueError("zero-dimensional arrays cannot be concatenated")
    axis = normalize_axis_index(axis, first.ndim)
    for index, one in enumerate(arrays):
        if one.ndim != first.ndim:
            raise ValueError(f"all the input arrays must have same number of dimensions, but the array at index 0 has {first.ndim} dimension(s) and the array at index {index} has {one.ndim} dimension(s)")
        for place, size in enumerate(one.shape):
            if place != axis and size is not first.shape[place] and size != first.shape[place]:
                raise ValueError(f"all the input array dimensions except for the concatenation axis must match exactly, but along dimension {place}, the array at index 0 has size {first.shape[place]} and the array at index {index} has size {size}")
    total = sum([one.shape[axis] for one in arrays])
    if out is None:
        made = _empty(first.shape[:axis] + (total,) + first.shape[axis + 1:], nt._common([one.dtype._code for one in arrays]) if dtype is None else dtype)
    else:
        made = out
    start = 0
    for one in arrays:
        shape = first.shape[:axis] + (one.shape[axis],) + first.shape[axis + 1:]
        made._view(shape, made._strides, made._address + start * made._strides[axis])._copy_from(one)
        start = start + one.shape[axis]
    return made


def broadcast_to(array, shape, subok=False):
    array, shape = asarray(array), _sizes(shape)
    if array.ndim > len(shape):
        raise ValueError("input operand has more dimensions than allowed by the axis remapping")
    for size, wanted in zip(reversed(array.shape), reversed(shape)):
        if size is not 1 and size is not wanted and size != wanted:
            raise ValueError(f"operands could not be broadcast together with remapped shapes [original->remapped]: {_shown(array.shape)}  and requested shape {_shown(shape)}")
    seen = array._expanded(shape)
    return ndarray(shape, array.dtype, seen._address, seen._strides, seen._storage, False)


def broadcast_shapes(*args):
    return _broadcast_shape([_sizes(shape) for shape in args], "shape mismatch: objects cannot be broadcast to a single shape.  Mismatch is between arg 0 with shape ")


def broadcast_arrays(*args, subok=False):
    arrays = [asarray(one) for one in args]
    shape = _broadcast_shape([one.shape for one in arrays])
    return tuple([one if one.shape == shape else broadcast_to(one, shape) for one in arrays])


@_staged.value
class broadcast:
    def __init__(self, *args):
        self._given = args
        arrays = [asarray(one) for one in args]
        self.shape = _broadcast_shape([one.shape for one in arrays])
        self.ndim = self.nd = len(self.shape)
        self.size = _staged.product(self.shape)
        self._arrays = tuple([broadcast_to(one, self.shape).ravel() for one in arrays])

    def __iter__(self):
        given = [(one,) if isinstance(one, int) else one for one in self._given]
        if all([isinstance(one, tuple) and len(one) in (1, self.size) for one in given]):
            return iter(zip(*[one * (self.size // len(one)) for one in given]))
        return iter(zip(*self._arrays))
`;
