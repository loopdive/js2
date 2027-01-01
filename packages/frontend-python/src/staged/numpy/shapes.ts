// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Part of `numpy._core.multiarray`: the shapes of arrays, and the steps between their elements. */
export const SHAPES = `class _Shaped:
    """What an array does with its shape."""

    def reshape(self, *shape, order="C", copy=None):
        assert order == "C", "only the order 'C' is supported"
        if len(shape) == 1 and not isinstance(shape[0], (int, nt.generic)):
            shape = shape[0]
        shape = [operator.index(size) for size in shape]
        wanted = tuple(shape)
        total = self.size
        unknown = [place for place, size in enumerate(shape) if size is -1]
        if len(unknown) > 1:
            raise ValueError("can only specify one unknown dimension")
        if unknown:
            rest = _staged.product([size for size in shape if size is not -1])
            fits = rest != 0 and total % rest == 0
            shape[unknown[0]] = total // rest if rest is not 0 else 0
        else:
            fits = _staged.product(shape) == total
        if not fits:
            # NumPy does not show an unknown size in front.
            known = wanted[1:] if tuple(wanted[:1]) == (-1,) else wanted
            shown = ",".join(["newaxis" if size is -1 else str(size) for size in known])
            raise ValueError(f"cannot reshape array of size {total} into shape ({shown + ',' if len(wanted) == 1 else shown})")
        strides = _strides_for(self.shape, self._strides, shape, self.itemsize)
        made = self.copy() if strides is None or copy else self
        return made._view(shape, _strides_of(shape, self.itemsize) if made is not self or strides is None else strides)

    def ravel(self, order="C"):
        assert order == "C", "only the order 'C' is supported"
        return self.contiguous().reshape(-1) if self.size is not 0 else self._view((0,), (self.itemsize,))

    def flatten(self, order="C"):
        assert order == "C", "only the order 'C' is supported"
        return self.copy().reshape((self.size,))

    def transpose(self, *axes):
        if len(axes) == 1 and (axes[0] is None or not isinstance(axes[0], (int, nt.generic))):
            axes = axes[0]
        if axes is None or len(axes) == 0:
            order = list(reversed(range(self.ndim)))
        else:
            if len(axes) != self.ndim:
                raise ValueError("axes don't match array")
            order = [normalize_axis_index(axis, self.ndim) for axis in axes]
            if len(set(order)) != len(order):
                raise ValueError("repeated axis in transpose")
        return self._view([self.shape[axis] for axis in order], [self._strides[axis] for axis in order])

    def swapaxes(self, axis1, axis2):
        order = list(range(self.ndim))
        one, two = normalize_axis_index(axis1, self.ndim, "axis1"), normalize_axis_index(axis2, self.ndim, "axis2")
        order[one], order[two] = two, one
        return self.transpose(order)

    def _with_last(self, axis, is_back=False):
        """With this dimension as the last one, or from there back to its place."""
        order = [place for place in range(self.ndim) if place != axis] + [axis]
        return self.transpose([order.index(place) for place in range(self.ndim)] if is_back else order)

    def squeeze(self, axis=None):
        if axis is None:
            axes = [place for place, size in enumerate(self.shape) if size is 1]
        else:
            axes = normalize_axis_tuple(axis, self.ndim)
            if any([self.shape[place] != 1 for place in axes]):
                raise ValueError("cannot select an axis to squeeze out which has size not equal to one")
        left = [place for place in range(self.ndim) if place not in axes]
        return self._view([self.shape[place] for place in left], [self._strides[place] for place in left])

    def diagonal(self, offset=0, axis1=0, axis2=1):
        if self.ndim < 2:
            raise ValueError("diag requires an array of at least two dimensions")
        one, two = normalize_axis_index(axis1, self.ndim, "axis1"), normalize_axis_index(axis2, self.ndim, "axis2")
        if one == two:
            raise ValueError("axis1 and axis2 cannot be the same")
        rows, columns = self.shape[one], self.shape[two]
        down, right = self._strides[one], self._strides[two]
        length = max(min(rows, columns - offset) if offset >= 0 else min(rows + offset, columns), 0)
        # An empty diagonal has no first element.
        address = self._address + (offset * right if offset >= 0 else -offset * down)
        left = [place for place in range(self.ndim) if place not in (one, two)]
        shape = [self.shape[place] for place in left] + [length]
        strides = [self._strides[place] for place in left] + [down + right]
        return ndarray(shape, self.dtype, address, strides, self._storage, False)

    def trace(self, offset=0, axis1=0, axis2=1, dtype=None, out=None):
        return self.diagonal(offset, axis1, axis2).sum(axis=-1, dtype=dtype, out=out)


def _strides_of(shape, itemsize):
    return tuple([_staged.product((*shape[axis + 1:], itemsize)) for axis in range(len(shape))])


def _strides_for(shape, strides, wanted, itemsize):
    """How \`wanted\` steps through the same elements; None if no strides do."""
    if _staged.product(shape) is 0:
        return _strides_of(wanted, itemsize)
    # Tuples, so that the evaluation knows how many dimensions there are: a list can become one of the run.
    strides = tuple([stride for size, stride in zip(shape, strides) if size is not 1])
    shape, wanted = tuple([size for size in shape if size is not 1]), tuple(wanted)
    if len(shape) == 0:
        return _strides_of(wanted, itemsize)
    found = ()
    place = len(wanted) - 1
    end = len(shape)
    for axis in range(len(shape) - 1, -1, -1):
        if axis > 0 and strides[axis - 1] is _staged.product((shape[axis], strides[axis])):
            continue
        # The elements of these dimensions lie at equal distances, and dimensions of the same size can share them.
        size, covered = _staged.product(shape[axis:end]), 1
        while place >= 0 and (covered is not size or wanted[place] is 1):
            found = (_staged.product((strides[end - 1], covered)), *found)
            covered = _staged.product((covered, wanted[place]))
            place -= 1
        if covered is not size:
            return _strides_of(wanted, itemsize) if axis is 0 and end is len(shape) and strides[-1] is itemsize else None
        end = axis
    return (0,) * (place + 1) + found


def _four(values, missing=0):
    assert len(values) <= 4, "more than four dimensions that do not lie together are not supported"
    return [missing] * (4 - len(values)) + list(values)


def _is_inner(strides, one, two):
    """Whether NumPy walks along the dimension \`one\` inside of \`two\`, which would be inside of it otherwise."""
    swaps = None
    for steps in strides:
        first, second = abs(steps[one]), abs(steps[two])
        if first and second:
            if second <= first:
                swaps = False
            elif swaps is None:
                swaps = True
    return swaps


def _over(kernel, shape, arrays):
    """Call a kernel for all elements of arrays of this shape, with as few and as long loops as NumPy makes of them."""
    strides, addresses = [], []
    kept = [axis for axis, size in enumerate(shape) if size is not 1]
    sizes = [shape[axis] for axis in kept]
    for one in arrays:
        strides.append([one._strides[axis] for axis in kept])
        addresses.append(one._address)
    if all([_staged.is_constant(step) for steps in strides for step in steps]):
        for axis, size in enumerate(sizes):
            steps = [one[axis] for one in strides]
            if max(steps) <= 0 and min(steps) < 0:
                for place, step in enumerate(steps):
                    addresses[place] = addresses[place] + step * (size - 1)
                    strides[place][axis] = -step
        # The innermost first, sorted by insertion.
        order = []
        for axis in reversed(range(len(sizes))):
            place = len(order)
            for before in range(len(order) - 1, -1, -1):
                swaps = _is_inner(strides, axis, order[before])
                if swaps:
                    place = before
                elif swaps is False:
                    break
            order.insert(place, axis)
        order = list(reversed(order))
        sizes = [sizes[axis] for axis in order]
        strides = [[steps[axis] for axis in order] for steps in strides]
    together, joined = [], [[] for _ in strides]
    for axis, size in enumerate(sizes):
        if together and all([steps[-1] is _staged.product((size, own[axis])) for steps, own in zip(joined, strides)]):
            together[-1] = _staged.product((together[-1], size))
            for steps, own in zip(joined, strides):
                steps[-1] = own[axis]
        else:
            together.append(size)
            for steps, own in zip(joined, strides):
                steps.append(own[axis])
    kernel(*addresses, *_four(together, 1), *[step for steps in joined for step in _four(steps)])


def _empty(shape, type):
    kind = nt.dtype(type)
    count = _staged.product(shape)
    # Memory comes in units of four bytes, and stays a multiple of eight.
    return ndarray(shape, kind, _k.allocate(count * 2 if kind.itemsize == 8 else (count + 7) // 8 * 2))


def _shown(shape):
    sizes = ",".join([str(size) for size in shape])
    return f"({sizes},)" if len(shape) == 1 else f"({sizes})"


def _broadcast_shape(shapes, text="operands could not be broadcast together with shapes "):
    """What fits all of the shapes. Without a text, the message names the two that do not."""
    length = max([len(shape) for shape in shapes])
    made = []
    for sizes in zip(*[(1,) * (length - len(shape)) + tuple(shape) for shape in shapes]):
        found = 1
        for size in sizes:
            if found is 1:
                found = size
            elif size is not 1 and size is not found:
                if _staged.is_constant(size) and _staged.is_constant(found):
                    if text is None:
                        one, two = sizes.index(found), sizes.index(size)
                        raise ValueError(f"shape mismatch: objects cannot be broadcast to a single shape.  Mismatch is between arg {one} with shape {shapes[one]} and arg {two} with shape {shapes[two]}.")
                    raise ValueError(text + "".join([_shown(shape) + " " for shape in shapes]))
                assert size == found, "arrays of sizes that are known only at run time and differ are not supported"
        made.append(found)
    return tuple(made)


def _fitting(value, shape, text="could not broadcast input array from shape {} into shape {}"):
    """The value seen with the shape of the elements that it is assigned to."""
    while value.ndim > len(shape) and value.shape[0] is 1:
        value = value[0, ...]
    fits = value.ndim <= len(shape)
    if fits:
        for size, wanted in zip(reversed(value.shape), reversed(shape)):
            if size is not 1 and size is not wanted:
                assert _staged.is_constant(size) or size == wanted or size != 1, "one element that is repeated because of a size known only at run time is not supported"
                fits = fits and size == wanted
    if not fits:
        before, between, behind = text.split("{}")
        raise ValueError(before + _shown(value.shape) + between + _shown(shape) + behind)
    return value._expanded(shape)


def normalize_axis_index(axis, ndim, msg_prefix=None):
    axis = operator.index(axis)
    if not -ndim <= axis < ndim:
        raise AxisError(axis, ndim, msg_prefix)
    return axis + ndim if axis < 0 else axis


def normalize_axis_tuple(axis, ndim):
    axes = [normalize_axis_index(one, ndim) for one in (axis if isinstance(axis, (tuple, list)) else (axis,))]
    if len(set(axes)) != len(axes):
        raise ValueError("duplicate value in 'axis'")
    return tuple(axes)
`;
