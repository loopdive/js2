// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Part of `numpy._core.multiarray`: the elements of arrays, by index and in order. */
export const INDEXING = `class _Indexed:
    """What an array does with its elements."""

    def __len__(self):
        if self.ndim == 0:
            raise TypeError("len() of unsized object")
        return self.shape[0]

    def __iter__(self):
        if self.ndim == 0:
            raise TypeError("iteration over a 0-d array")
        for index in range(self.shape[0]):
            yield self[index]

    def __contains__(self, value):
        return (self == value).any()

    def __bool__(self):
        if self.size == 0:
            raise ValueError("The truth value of an empty array is ambiguous. Use \`array.size > 0\` to check that an array is not empty.")
        if self.size != 1:
            raise ValueError("The truth value of an array with more than one element is ambiguous. Use a.any() or a.all()")
        return nt._loads(self._address, self.dtype._code) != 0

    def _one(self):
        if self.ndim != 0:
            raise TypeError("only 0-dimensional arrays can be converted to Python scalars")
        return nt._loads(self._address, self.dtype._code)

    def __int__(self):
        return int(self._one())

    def __float__(self):
        return float(self._one())

    def __index__(self):
        if self.ndim != 0 or self.dtype._code != "q":
            raise TypeError("only integer scalar arrays can be converted to a scalar index")
        return self._one()

    def item(self, *args):
        if len(args) == 0:
            if self.size != 1:
                raise ValueError("can only convert an array of size 1 to a Python scalar")
            return nt._loads(self._address, self.dtype._code)
        index = args[0] if len(args) == 1 else args
        return (self.ravel() if isinstance(index, int) else self)[index].item()

    def tolist(self):
        if self.ndim == 0:
            return self._one()
        if self.ndim == 1:
            step = self._strides[0]
            return [nt._loads(self._address + index * step, self.dtype._code) for index in _staged.indices(self.shape[0])]
        return [self[index].tolist() for index in range(self.shape[0])]

    def _at(self, index):
        """The view that integers, slices, None and \`...\` stand for, with the arrays of indices and their dimensions."""
        index = [_index_of(one) for one in (index if isinstance(index, tuple) else (index,))]
        taken = sum([one.ndim if isinstance(one, ndarray) and one.dtype._code == "?" else 1 for one in index if one is not None and one is not ...])
        if taken > self.ndim:
            raise IndexError(f"too many indices for array: array is {self.ndim}-dimensional, but {taken} were indexed")
        dots = [place for place, one in enumerate(index) if one is ...]
        if len(dots) > 1:
            raise IndexError("an index can only have a single ellipsis ('...')")
        place = dots[0] if dots else len(index)
        index = index[:place] + [slice(None)] * (self.ndim - taken) + index[place + 1:]
        # Beside an array, an integer is an array of indices, too.
        has_arrays = any([isinstance(one, ndarray) for one in index])
        address, shape, strides, arrays, places = self._address, [], [], [], []
        axis = 0
        for order, one in enumerate(index):
            if one is None:
                shape.append(1)
                strides.append(0)
            elif isinstance(one, ndarray):
                if one.dtype._code == "?":
                    for part, size in enumerate(one.shape):
                        if size != self.shape[axis + part]:
                            raise IndexError(f"boolean index did not match indexed array along axis {axis + part}; size of axis is {self.shape[axis + part]} but size of corresponding boolean axis is {size}")
                    found = one.nonzero()
                else:
                    found = [one]
                for part in found:
                    arrays.append((part, axis))
                    axis += 1
                places.append((order, len(shape)))
            else:
                size, stride = self.shape[axis], self._strides[axis]
                if isinstance(one, slice):
                    start, length, step = _bounds(one, size)
                    address += start * stride
                    shape.append(length)
                    strides.append(stride * step)
                elif has_arrays:
                    arrays.append((asarray(one), axis))
                    places.append((order, len(shape)))
                else:
                    address += _position(one, size, axis) * stride
                axis += 1
        found = self._view(shape, strides, address)
        if not arrays:
            return found, None, 0
        # Next to each other they are replaced where they stand, otherwise in front.
        orders = [order for order, _ in places]
        is_together = orders == list(range(orders[0], orders[0] + len(orders)))
        return found, arrays, places[0][1] if is_together else 0

    def _distances(self, arrays):
        """How far the elements that the arrays of indices name are from the first one, in bytes."""
        sizes = [one.shape for one, _ in arrays]
        shape = _broadcast_shape(sizes, "shape mismatch: indexing arrays could not be broadcast together with shapes ")
        made = _empty(shape, "q")
        made.fill(0)
        for one, axis in arrays:
            indices = one._expanded(shape).contiguous()
            if _k.np_distances(made._address, indices._address, made.size, self.shape[axis], self._strides[axis]):
                raise IndexError(f"index {nt._whole(_k.np_bad_index())} is out of bounds for axis {axis} with size {self.shape[axis]}")
        return made

    def _parts(self, kernel, view, distances, place, other):
        """Move the elements between \`view\` at each distance and \`other\`, which has the shape of the result."""
        end = place + distances.ndim
        steps = other._strides[place:end]
        step = steps[-1] if steps else 0
        rest = other._strides[:place] + other._strides[end:]
        sizes = [*_four(view.shape, 1), *_four(rest), *_four(view._strides)]
        kernel(other._address, view._address, distances._address, distances.size, step, self.itemsize, *sizes)

    def __getitem__(self, index):
        found, arrays, place = self._at(index)
        if not arrays:
            has_dots = index is ... or isinstance(index, tuple) and any([one is ... for one in index])
            if found.ndim or has_dots:
                return found
            return self.dtype.type(nt._loads(found._address, self.dtype._code))
        distances = self._distances(arrays)
        made = _empty(found.shape[:place] + distances.shape + found.shape[place:], self.dtype)
        self._parts(_k.np_gather, found, distances, place, made)
        return made if made.ndim else made[()]

    def __setitem__(self, index, value):
        self._require_writeable()
        found, arrays, place = self._at(index)
        if not arrays and found.ndim == 0 and isinstance(value, (int, float, nt.generic)):
            _stores(found, value)
            return
        value = asarray(value)
        if not arrays:
            found._copy_from(_fitting(value, found.shape))
            return
        distances = self._distances(arrays)
        shape = found.shape[:place] + distances.shape + found.shape[place:]
        value = _fitting(value, shape, "shape mismatch: value array of shape {} could not be broadcast to indexing result of shape {}")
        value = value._as(self.dtype._code)._apart_from(self)
        end = place + distances.ndim
        is_even = value._strides[place:end] == _strides_of(shape, self.itemsize)[place:end] or not any(value._strides[place:end])
        self._parts(_k.np_scatter, found, distances, place, value if is_even else value.copy())

    def nonzero(self):
        if self.ndim == 0:
            raise ValueError("Calling nonzero on 0d arrays is not allowed. Use np.atleast_1d(scalar).nonzero() instead. If the context of this error is of the form \`arr[nonzero(cond)]\`, just use \`arr[cond]\`.")
        array = self._as("?").contiguous()
        count = count_nonzero(array)
        found = []
        for axis, size in enumerate(self.shape):
            made = _empty((count,), "q")
            _k.np_nonzero(made._address, array._address, self.size, size, _staged.product(self.shape[axis + 1:]))
            found.append(made)
        return tuple(found)

    def take(self, indices, axis=None, out=None, mode="raise"):
        assert mode == "raise" and out is None, "this take is not supported"
        if axis is None:
            return self.ravel()[asarray(indices)]
        return self[(slice(None),) * normalize_axis_index(axis, self.ndim) + (asarray(indices),)]

    def compress(self, condition, axis=None, out=None):
        assert out is None, "out= is not supported here"
        return self.take(asarray(condition).nonzero()[0], axis)

    def repeat(self, repeats, axis=None):
        if axis is None:
            return self.ravel().repeat(repeats, 0)
        axis = normalize_axis_index(axis, self.ndim)
        if isinstance(repeats, (list, tuple)):
            if len(repeats) != self.shape[axis]:
                raise ValueError(f"operands could not be broadcast together with shape ({self.shape[axis]},) ({len(repeats)},)")
            return self.take([place for place, count in enumerate(repeats) for _ in range(count)], axis)
        repeats = operator.index(repeats)
        before, behind = self.shape[:axis + 1], self.shape[axis + 1:]
        wide = self[(slice(None),) * (axis + 1) + (None,)]
        return wide._expanded(before + (repeats,) + behind).copy().reshape(self.shape[:axis] + (self.shape[axis] * repeats,) + behind)


class _Ordered:
    """What an array does with the order of its elements."""

    def _sorts(self, kernel, axis, kind, order, stable, descending, made=None):
        assert order is None and not descending, "this order is not supported"
        assert kind is None or stable is None, "\`kind\` and \`stable\` parameters can't be provided at the same time. Use only one of them."
        rows = self._with_last(normalize_axis_index(axis, self.ndim))
        rows = rows.copy() if made is None else rows.contiguous()
        count = rows.shape[-1]
        work = _k.allocate(2 * count)
        kernel = getattr(_k, f"np_{kernel}_{self.dtype._loops}")
        places = () if made is None else (made(rows.shape),)
        kernel(*[one._address for one in places], rows._address, work, _staged.product(rows.shape[:-1]), count)
        return places[0] if places else rows

    def sort(self, axis=-1, kind=None, order=None, *, stable=None, descending=None):
        self._require_writeable("sort array is read-only")
        if self.ndim == 0:
            raise AxisError(-1, 0)
        rows = self._sorts("sort", axis, kind, order, stable, descending)
        self._with_last(normalize_axis_index(axis, self.ndim))._copy_from(rows)

    def argsort(self, axis=-1, kind=None, order=None, *, stable=None, descending=None):
        if axis is None or self.ndim == 0:
            return self.ravel().argsort(-1, kind, order, stable=stable, descending=descending)
        made = self._sorts("argsort", axis, kind, order, stable, descending, lambda shape: _empty(shape, "q"))
        return made._with_last(normalize_axis_index(axis, self.ndim), True)

    def searchsorted(self, v, side="left", sorter=None):
        if self.ndim != 1:
            raise ValueError("object too deep for desired array" if self.ndim else "object of too small depth for desired array")
        assert sorter is None and side in ("left", "right"), "this search is not supported"
        values = asarray(v)
        code = nt._common([self.dtype._code, values.dtype._code])
        rows, values = self._as(code).contiguous(), values._as(code).contiguous()
        made = _empty(values.shape, "q")
        kernel = getattr(_k, f"np_search_{rows.dtype._loops}")
        kernel(made._address, rows._address, values._address, self.shape[0], values.size, side == "right")
        return made if made.ndim else made[()]

    def _arg(self, name, axis, out, keepdims):
        assert out is None, "out= is not supported here"
        if axis is None:
            made = self.ravel()._arg(name, 0, None, False)
            return asarray(made).reshape((1,) * self.ndim) if keepdims else made
        array = self if self.dtype._code != "?" or name == "argmax" else self._as("q")
        axis = normalize_axis_index(axis, self.ndim)
        if self.shape[axis] == 0:
            raise ValueError(f"attempt to get {name} of an empty sequence")
        rows = array._with_last(axis).contiguous()
        made = _empty(rows.shape[:-1], "q")
        getattr(_k, f"np_{array.dtype._loops}_{name}")(made._address, rows._address, made.size, rows.shape[-1])
        if keepdims:
            return made.reshape(self.shape[:axis] + (1,) + self.shape[axis + 1:])
        return made if made.ndim else made[()]

    def argmax(self, axis=None, out=None, *, keepdims=False):
        return self._arg("argmax", axis, out, keepdims)

    def argmin(self, axis=None, out=None, *, keepdims=False):
        return self._arg("argmin", axis, out, keepdims)


@_staged.value
class flatiter:
    """The elements in their order, whatever the shape."""

    def __init__(self, array):
        self.base = array

    def __len__(self):
        return self.base.size

    def __iter__(self):
        return iter(self.base.ravel())

    def __getitem__(self, index):
        found = self.base.ravel()[index]
        return found.copy() if isinstance(found, ndarray) else found

    def __setitem__(self, index, value):
        row = self.base.ravel()
        place, value = row[index], asarray(value)
        assert value.ndim == 0 or value.size == asarray(place).size, "a value with another number of elements is not supported"
        row[index] = value if value.ndim == 0 else value.ravel()
        if not self.base._is_contiguous():
            self.base._copy_from(row.reshape(self.base.shape))

    def copy(self):
        return self.base.flatten()


def _index_of(one):
    """What stands in brackets: an integer, a slice, None, \`...\` or an array."""
    if one is None or one is ... or isinstance(one, slice):
        return one
    if isinstance(one, bool) or isinstance(one, nt.bool):
        assert False, "an index that is a truth value is not supported"
    if isinstance(one, int):
        return one
    if isinstance(one, nt.int64):
        return one._value
    if isinstance(one, (list, range)):
        one = _empty((0,), "q") if len(one) is 0 else asarray(one)
    if not isinstance(one, ndarray) or one.dtype._code == "d":
        raise IndexError(
            "arrays used as indices must be of integer (or boolean) type"
            if isinstance(one, ndarray)
            else "only integers, slices (\`:\`), ellipsis (\`...\`), numpy.newaxis (\`None\`) and integer or boolean arrays are valid indices"
        )
    return one


def _position(index, size, axis):
    place = index + size if index < 0 else index
    if not 0 <= place < size:
        raise IndexError(f"index {index} is out of bounds for axis {axis} with size {size}")
    return place


def _bounds(one, size):
    """Where a slice starts, how many elements it has and how many places lie between them."""
    start, stop, step = [None if bound is None else operator.index(bound) for bound in (one.start, one.stop, one.step)]
    step = 1 if step is None else step
    assert _staged.is_constant(step), "a slice with a step that is known only at run time is not supported"
    if step == 0:
        raise ValueError("slice step cannot be zero")
    if step > 0:
        first = _bound(start, size, 0, 0, size)
        last = _bound(stop, size, size, 0, size)
        length = last - first if step == 1 else (last - first + step - 1) // step
    else:
        first = _bound(start, size, size - 1, -1, size - 1)
        last = _bound(stop, size, -1, -1, size - 1)
        length = (first - last - step - 1) // -step
    # Of the common slices it is known that they do not end before they start.
    if not (first is 0 or (start is None and stop is None)):
        length = max(length, 0)
    return (first, length, step) if step > 0 or length is not 0 else (0, 0, step)


def _bound(bound, size, otherwise, least, most):
    if bound is None:
        return otherwise
    return max(bound + size, least) if bound < 0 else min(bound, most)


def _stores(place, value):
    code = place.dtype._code
    value = nt._plain(value)
    if code == "q" and isinstance(value, float):
        # The conversion is that of arrays.
        place._copy_from(asarray(value))
    else:
        getattr(_k, f"np_store_{place.dtype._loops}")(place._address, value)
`;
