// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `torch`: tensors and the functions on them that the programs use, in Python on the kernels. */
export const TENSORS = `# \`is\` holds for two numbers that are surely the same: constants, or the same variable of the program that is left. It
# is decided at compile time, where \`==\` can become code.
import _kernels
import _staged
import _webgpu
from torch._gradients import backward, enable_grad, is_grad_enabled, is_recorded, no_grad, recorded, require_unrecorded


@_staged.value
class dtype:
    is_complex = False

    def __init__(self, name, is_floating_point):
        self._name = name
        self.is_floating_point = is_floating_point

    def __eq__(self, other):
        return self is other

    def __ne__(self, other):
        return self is not other

    def __repr__(self):
        return "torch." + self._name


# Under this name also where a parameter is called \`dtype\`.
_Type = dtype

float32 = dtype("float32", True)
float = float32
long = dtype("int64", False)
int64 = long
bool = dtype("bool", False)
Size = _staged.size


class memory_format:
    pass


class Generator:
    pass


@_staged.value
class device:
    def __init__(self, type, index=None):
        if isinstance(type, _Device):
            self.type, self.index = type.type, type.index
            return
        self.type, *number = type.split(":")
        known = self.type == "cpu" or self.type == _staged.accelerator()
        assert known, f"there is no device '{self.type}' here: torch.accelerator says whether there is one besides the CPU"
        self.index = int(number[0]) if number else index
        assert self.index is None or self.index == 0, "there is one device of each type"

    def __eq__(self, other):
        return isinstance(other, _Device) and self.type == other.type and self.index == other.index

    def __ne__(self, other):
        return not self == other

    def __str__(self):
        return self.type if self.index is None else f"{self.type}:{self.index}"

    def __repr__(self):
        return f"device(type='{self.type}')" if self.index is None else f"device(type='{self.type}', index={self.index})"


# Under this name also where a parameter is called \`device\`.
_Device = device
_CPU = device("cpu")


def _placed(wanted):
    """The device of a tensor that is wanted on a device with this name, or on the usual one."""
    if wanted is None:
        return _CPU
    kind = wanted.type if isinstance(wanted, _Device) else _Device(wanted).type
    return _CPU if kind == "cpu" else _Device(kind, 0)


def _kernels_of(first, *others):
    """The kernels of the device that has the tensors."""
    for other in others:
        if other.device != first.device:
            raise RuntimeError(
                f"Expected all tensors to be on the same device, but found at least two devices, {first.device} and {other.device}!"
            )
    return _webgpu if first.device.type == "webgpu" else _kernels


@_staged.value
class Tensor:
    """Elements of four bytes each at an address: single floats, or integers for the other types."""

    is_meta = False
    _is_param = False
    _is_buffer = False

    def __new__(cls, shape, dtype, address, strides=None, storage=None, device=_CPU):
        self = object.__new__(cls)
        self.shape = _staged.size(tuple(shape))
        self.dtype = dtype
        self.device = device
        self._address = address
        self._strides = _strides_of(self.shape) if strides is None else tuple(strides)
        # The same for all tensors that share elements.
        self._storage = address if storage is None else storage
        self.requires_grad, self.is_leaf = False, True
        self.grad = self.grad_fn = None
        # Of an integer that is the sum of another tensor and a known number: the address of that tensor, and the number.
        self._sum_of = None
        return self

    @staticmethod
    def _make_subclass(cls, data, requires_grad=False):
        made = Tensor.__new__(cls, data.shape, data.dtype, data._address, data._strides, data._storage, data.device)
        made.requires_grad = requires_grad
        return made

    def requires_grad_(self, requires_grad=True):
        self.requires_grad = requires_grad
        return self

    @property
    def data(self):
        return self.detach()

    @data.setter
    def data(self, other):
        """Have the elements of the other one, for all who have this tensor."""
        self.shape, self.dtype, self.device = other.shape, other.dtype, other.device
        self._address, self._strides, self._storage = other._address, other._strides, other._storage

    def is_floating_point(self):
        return self.dtype.is_floating_point

    def is_complex(self):
        return False

    def _view(self, shape, strides, address=None):
        return Tensor(shape, self.dtype, self._address if address is None else address, strides, self._storage, self.device)

    def size(self, dim=None):
        return self.shape if dim is None else self.shape[dim]

    def dim(self):
        return len(self.shape)

    def numel(self):
        return _staged.product(self.shape)

    def is_contiguous(self):
        return all(
            size is 1 or stride is wanted
            for size, stride, wanted in zip(self.shape, self._strides, _strides_of(self.shape))
        )

    def contiguous(self):
        if self.is_contiguous():
            return self
        made = _empty(self.shape, self.dtype, self.device)
        made._put(self)
        return recorded(made, (self,), lambda gradient: (gradient,))

    def _floats(self):
        """The address of its elements, one behind the other."""
        assert self.dtype == float32, "integers are not supported here"
        return self.contiguous()._address

    def _integers(self):
        assert self.dtype == long, "only integers are supported here"
        return self.contiguous()._address

    def clone(self):
        made = _empty(self.shape, self.dtype, self.device)
        made._put(self)
        return recorded(made, (self,), lambda gradient: (gradient,))

    def copy_(self, source):
        require_unrecorded(self)
        assert not is_recorded(source), "gradients do not go through copy_"
        return self._put(source)

    def _put(self, source):
        assert source.dtype == self.dtype, "a conversion between types is not supported"
        source = source.to(self.device)._expanded(self.shape)
        _kernels_of(self).copy(self._address, source._address, *_four(self.shape, 1), *_four(self._strides), *_four(source._strides))
        return self

    def fill_(self, value):
        if self.dtype == float32:
            _kernels_of(self).fill(self._address, value, *_four(self.shape, 1), *_four(self._strides))
        else:
            _kernels_of(self).fill_int(self._address, int(value), *_four(self.shape, 1), *_four(self._strides))
        return self

    def zero_(self):
        require_unrecorded(self)
        return self.fill_(0)

    def backward(self, gradient=None):
        if gradient is None:
            if self.numel() is not 1:
                raise RuntimeError("grad can be implicitly created only for scalar outputs")
            gradient = _empty(self.shape, self.dtype, self.device).fill_(1.0)
        backward(self, gradient)

    def _all(self):
        """The address of its elements for random numbers, if nothing else lies between them."""
        assert self.device == _CPU, "random numbers are made on the CPU: move the tensor afterwards"
        assert self.is_contiguous(), "random numbers for a part of a tensor are not supported"
        return self._floats()

    def uniform_(self, a=0.0, b=1.0, generator=None):
        assert generator is None, "a generator is not supported"
        _kernels.uniform(self._all(), self.numel(), a, b)
        return self

    def normal_(self, mean=0.0, std=1.0, generator=None):
        assert generator is None, "a generator is not supported"
        _kernels.normal(self._all(), self.numel(), mean, std)
        return self

    def argmax(self, dim=None, keepdim=False):
        return argmax(self, dim, keepdim)

    def softmax(self, dim, dtype=None):
        return softmax(self, dim, dtype)

    def _expanded(self, shape):
        missing = len(shape) - len(self.shape)
        assert missing >= 0, "the tensor has too many dimensions"
        strides = [0] * missing
        for size, wanted, stride in zip(self.shape, shape[missing:], self._strides):
            if size is 1:
                strides.append(0)
            else:
                assert size == wanted, "the sizes of the tensors do not match"
                strides.append(stride)
        return self._view(shape, strides)

    def expand(self, *shape):
        shape = _shape(shape)
        missing = len(shape) - len(self.shape)
        shape = [self.shape[index - missing] if size is -1 else size for index, size in enumerate(shape)]
        return recorded(self._expanded(shape), (self,), lambda gradient: (gradient._summed_to(self.shape),))

    def repeat(self, *sizes):
        sizes = _shape(sizes)
        own = [1] * (len(sizes) - len(self.shape)) + list(self.shape)
        rows = self.reshape([part for size in own for part in (1, size)])
        rows = rows.expand([part for pair in zip(sizes, own) for part in pair])
        return rows.reshape([times * size for times, size in zip(sizes, own)])

    def repeat_interleave(self, repeats, dim=None):
        assert dim is None and isinstance(repeats, int), "repeat_interleave takes one number and no dimension"
        return self.reshape(-1, 1).expand(-1, repeats).reshape(-1)

    def view(self, *shape):
        shape = _shape(shape)
        total = self.numel()
        if _has(shape, -1):
            rest = _staged.product([size for size in shape if size is not -1])
            shape = [total // rest if size is -1 else size for size in shape]
        assert _staged.product(shape) == total, "the shape does not fit the number of elements"
        strides = _strides_for(self.shape, self._strides, shape)
        assert strides is not None, "view needs a tensor whose elements lie together: use reshape or contiguous"
        return recorded(self._view(shape, strides), (self,), lambda gradient: (gradient.reshape(self.shape),))

    def reshape(self, *shape):
        return self.contiguous().view(*shape)

    def transpose(self, one, two):
        order = list(range(len(self.shape)))
        one, two = order[one], order[two]
        order[one], order[two] = two, one
        made = self._view([self.shape[axis] for axis in order], [self._strides[axis] for axis in order])
        return recorded(made, (self,), lambda gradient: (gradient.transpose(one, two),))

    def unsqueeze(self, dim):
        dim = range(len(self.shape) + 1)[dim]
        return self.view(*self.shape[:dim], 1, *self.shape[dim:])

    def squeeze(self, dim):
        dim = range(len(self.shape))[dim]
        return self.view(*self.shape[:dim], *self.shape[dim + 1:]) if self.shape[dim] is 1 else self

    def flatten(self, start_dim=0):
        return self.reshape(*self.shape[:start_dim], -1)

    def t(self):
        assert len(self.shape) <= 2, "only a tensor of two dimensions can be transposed this way"
        return self.transpose(0, 1) if len(self.shape) == 2 else self

    @property
    def T(self):
        return self.t()

    def _narrow(self, dim, start, length):
        shape = list(self.shape)
        shape[dim] = length
        made = self._view(shape, self._strides, self._address + 4 * (start * self._strides[dim]))
        return recorded(made, (self,), lambda gradient: (self._zeros_but(gradient, lambda all: all._narrow(dim, start, length)),))

    def _zeros_but(self, part, place):
        """The gradient of this tensor from that of the part that \`place\` finds."""
        made = _empty(self.shape, self.dtype, self.device).fill_(0.0)
        place(made)._put(part)
        return made

    def split(self, size, dim=0):
        dim = range(len(self.shape))[dim]
        total = self.shape[dim]
        return tuple([self._narrow(dim, start, min(size, total - start)) for start in range(0, total, size)])

    def __len__(self):
        return self.shape[0]

    def __iter__(self):
        return iter([self[index] for index in range(self.shape[0])])

    def _at(self, index):
        """The view that an index of integers, slices, None and \`...\` stands for."""
        index = list(index) if isinstance(index, tuple) else [index]
        if _has(index, ...):
            place = [one is ... for one in index].index(True)
            missing = len(self.shape) - len([one for one in index if one is not None and one is not ...])
            index = index[:place] + [slice(None, None, None)] * missing + index[place + 1:]
        address = self._address
        shape, strides = [], []
        axis = 0
        for one in index:
            if one is None:
                shape.append(1)
                strides.append(0)
                continue
            size, stride = self.shape[axis], self._strides[axis]
            axis += 1
            if isinstance(one, list):
                assert len(one) == 1, "only a list of one index is supported"
                start, length, keeps = _index(one[0], size), 1, True
            elif isinstance(one, slice):
                assert one.step is None or one.step is 1, "a slice with a step is not supported"
                start, length = _part(one, size)
                keeps = True
            else:
                assert one is not True and one is not False, "an index that is a truth value is not supported"
                start, length, keeps = _index(one, size), 1, False
            address += 4 * (start * stride)
            if keeps:
                shape.append(length)
                strides.append(stride)
        return self._view(shape + list(self.shape[axis:]), strides + list(self._strides[axis:]), address)

    def _rows_at(self, indices):
        """The rows that a tensor of indices names."""
        table = self.contiguous()
        size = _staged.product(self.shape[1:])
        made = _empty((*indices.shape, *self.shape[1:]), self.dtype, self.device)
        kernels = _kernels_of(self, indices)
        if kernels.embedding(made._address, indices._integers(), table._address, indices.numel(), self.shape[0], size) == 0:
            raise IndexError("index is out of bounds for dimension 0")
        return recorded(made, (self,), lambda gradient: (self._from_rows(indices, gradient),))

    def _from_rows(self, indices, gradient):
        """The gradient of this tensor from that of the rows."""
        made = _empty(self.shape, self.dtype, self.device)
        _kernels_of(self).embedding_gradient(
            made._address, indices._integers(), gradient._floats(),
            indices.numel(), self.shape[0], _staged.product(self.shape[1:]),
        )
        return made

    def __getitem__(self, index):
        if isinstance(index, Tensor) and len(index.shape) > 0:
            return self._rows_at(index)
        found = recorded(self._at(index), (self,), lambda gradient: (self._zeros_but(gradient, lambda all: all._at(index)),))
        copies = any(isinstance(one, list) for one in (index if isinstance(index, tuple) else (index,)))
        return found.clone() if copies else found

    def __setitem__(self, index, value):
        require_unrecorded(self)
        if isinstance(index, Tensor):
            assert index.dtype == bool, "an assignment through a tensor of indices is not supported"
            assert index.shape == self.shape, "a mask needs the shape of the tensor"
            self._fill_where(index, value)
        elif isinstance(value, Tensor):
            self._at(index).copy_(value)
        else:
            self._at(index).fill_(value)
        return self

    def _fill_where(self, mask, value):
        assert mask.dtype == bool and not isinstance(value, Tensor), "this mask or value is not supported"
        assert self.dtype == float32 or not isinstance(value, _staged.float), "integers with a float are not supported"
        mask = mask._expanded(self.shape)
        kernels = _kernels_of(self, mask)
        fill = kernels.fill_where if self.dtype == float32 else kernels.fill_int_where
        fill(self._address, mask._address, value, *_four(self.shape, 1), *_four(self._strides), *_four(mask._strides))

    def masked_fill(self, mask, value):
        made = _empty(self.shape, self.dtype, self.device)
        made._put(self)
        made._fill_where(mask, value)
        return recorded(made, (self,), lambda gradient: (gradient.masked_fill(mask, 0.0),))

    def _with(self, other, operator, dtype=None):
        """\`operator\` of the elements of both; a number stands for a tensor of that number."""
        if not isinstance(other, Tensor):
            number = other
            assert self.dtype == float32 or not isinstance(number, _staged.float), "integers with a float are not supported"
            other = _empty((1,), self.dtype, self.device)
            other.fill_(number)
        assert self.dtype == other.dtype, "tensors of two types are not supported"
        assert self.dtype != bool or operator >= 4, "arithmetic on truth values is not supported"
        if self.dtype != float32:
            operator += 16
        shape = _broadcast(self.shape, other.shape)
        made = _empty(shape, dtype or self.dtype, self.device)
        one, two = self._expanded(shape), other._expanded(shape)
        _kernels_of(self, other).combine(
            operator, made._address, one._address, two._address,
            *_four(shape, 1), *_four(one._strides), *_four(two._strides),
        )
        return made

    def _recorded_with(self, other, operator, slopes):
        """\`slopes\` gives the gradients for both before they are summed over what was broadcast."""
        made = self._with(other, operator)
        others = other if isinstance(other, Tensor) else None

        def gradients(gradient):
            one, two = slopes(gradient)
            return (
                one()._summed_to(self.shape) if self.requires_grad else None,
                two()._summed_to(other.shape) if others is not None and other.requires_grad else None,
            )

        return recorded(made, (self, others), gradients)

    def _summed_to(self, shape):
        """The sums over all dimensions that a tensor of that shape was repeated along."""
        missing = len(self.shape) - len(shape)
        axes = [axis for axis, size in enumerate(self.shape) if axis < missing or shape[axis - missing] is 1 and size is not 1]
        return self.sum(axes, keepdim=True).view(tuple(shape)) if len(axes) > 0 else self

    def sum(self, dim=None, keepdim=False, dtype=None):
        assert self.dtype == float32 and dtype is None, "only sums of floats are supported"
        dimensions = range(len(self.shape))
        axes = list(dimensions) if dim is None else [dimensions[axis] for axis in (dim if isinstance(dim, (tuple, list)) else (dim,))]
        rest = [axis for axis in dimensions if axis not in axes]
        shape = [self.shape[axis] for axis in rest]
        made = _empty(shape, float32, self.device)
        _kernels_of(self).sum(
            made._address, self._address, *_four(shape, 1), *_four([self._strides[axis] for axis in rest]),
            *_four([self.shape[axis] for axis in axes], 1), *_four([self._strides[axis] for axis in axes]),
        )
        kept = [1 if axis in axes else size for axis, size in enumerate(self.shape)]
        recorded(made, (self,), lambda gradient: (gradient.reshape(tuple(kept))._expanded(self.shape),))
        return made.view(tuple(kept)) if keepdim else made

    def mean(self, dim=None, keepdim=False):
        total = self.sum(dim, keepdim)
        return total / _staged.quotient(self.numel(), total.numel())

    def _mapped(self, kind, slope, extra=0.0):
        """A function of each element, whose number is that of the kernel. \`slope\` gives its derivative from the result."""
        made = _empty(self.shape, float32, self.device)
        source = self.contiguous()._address if kind == 6 else self._floats()
        _kernels_of(self).map(kind, made._address, source, self.numel(), extra)
        return recorded(made, (self,), lambda gradient: (gradient * slope(made.detach()),))

    def log(self):
        return self._mapped(0, lambda _: 1.0 / self.detach())

    def sqrt(self):
        return self._mapped(1, lambda made: 0.5 / made)

    def tanh(self):
        return self._mapped(2, lambda made: 1.0 - made * made)

    def sigmoid(self):
        return self._mapped(3, lambda made: made * (1.0 - made))

    def sin(self):
        return self._mapped(4, lambda _: self.detach().cos())

    def cos(self):
        return self._mapped(5, lambda _: -self.detach().sin())

    def abs(self):
        return self._mapped(8, lambda _: (self.detach() > 0).float() - (self.detach() < 0).float())

    def exp(self):
        return exp(self)

    def relu(self):
        return relu(self)

    def __pow__(self, exponent):
        assert not isinstance(exponent, Tensor), "a tensor as an exponent is not supported"
        if exponent is 2:
            return self * self
        return self._mapped(7, lambda _: exponent * self.detach() ** (exponent - 1), exponent)

    def square(self):
        return self * self

    def __add__(self, other):
        if self.dtype == long and len(self.shape) == 0 and isinstance(other, int):
            made = self._with(other, 0)._view((), ())
            address, number = self._sum_of or (self._address, 0)
            made._sum_of = (address, number + other)
            return made
        return self._recorded_with(other, 0, lambda gradient: (lambda: gradient, lambda: gradient))

    __radd__ = __add__

    def __sub__(self, other):
        return self._recorded_with(other, 1, lambda gradient: (lambda: gradient, lambda: -gradient))

    def __rsub__(self, other):
        return -self + other

    def __mul__(self, other):
        return self._recorded_with(other, 2, lambda gradient: (lambda: gradient * _detached(other), lambda: gradient * self.detach()))

    __rmul__ = __mul__

    def __truediv__(self, other):
        assert self.dtype == float32, "a division of integers is not supported"
        return self._recorded_with(
            other, 3,
            lambda gradient: (
                lambda: gradient / _detached(other),
                lambda: -gradient * self.detach() / (_detached(other) * _detached(other)),
            ),
        )

    def __rtruediv__(self, other):
        return _empty((1,), self.dtype, self.device).fill_(other) / self

    def _become(self, other, result):
        require_unrecorded(self)
        shares = isinstance(other, Tensor) and other._storage is self._storage and other is not self
        assert not shares, "a change of a tensor by a part of itself is not supported"
        return self.copy_(result)

    def __iadd__(self, other):
        return self._become(other, self + other)

    def __isub__(self, other):
        return self._become(other, self - other)

    def __imul__(self, other):
        return self._become(other, self * other)

    def __itruediv__(self, other):
        return self._become(other, self / other)

    def __lt__(self, other):
        return self._with(other, 4, bool)

    def __le__(self, other):
        return self._with(other, 5, bool)

    def __gt__(self, other):
        return self._with(other, 6, bool)

    def __ge__(self, other):
        return self._with(other, 7, bool)

    def __eq__(self, other):
        return self._with(other, 8, bool)

    def __ne__(self, other):
        return self._with(other, 9, bool)

    def __neg__(self):
        return self * -1

    def __matmul__(self, other):
        return matmul(self, other)

    def __bool__(self):
        if self.numel() is not 1:
            raise RuntimeError("Boolean value of Tensor with more than one value is ambiguous")
        return self._number() != 0

    def item(self):
        assert self.numel() is 1, "only a tensor with one element is a number"
        return self._number()

    def _number(self):
        if self.device != _CPU:
            return self.cpu()._number()
        if self.dtype == float32:
            return _kernels.load(self._address)
        number = _kernels.load_int(self._address)
        return number != 0 if self.dtype == bool else number

    def tolist(self):
        if self.device != _CPU:
            return self.cpu().tolist()
        if len(self.shape) == 0:
            return self._number()
        if len(self.shape) == 1:
            size, stride = self.shape[0], self._strides[0]
            return [self._view((), (), self._address + 4 * (index * stride))._number() for index in _staged.indices(size)]
        return [self[index].tolist() for index in range(self.shape[0])]

    def to(self, *targets, **options):
        device, dtype, _, _ = _parse_to(*targets, **options)
        assert dtype is None or dtype == self.dtype, "a conversion between types is not supported"
        place = self.device if device is None else _placed(device)
        return self if place == self.device else self._copy_on(place)

    def _copy_on(self, place):
        """A copy on a device that is not its own. One of the two is the CPU."""
        source = self.detach().contiguous()
        made = _empty(self.shape, self.dtype, place)
        if place != _CPU:
            _webgpu.upload(made._address, source._address, self.numel())
        elif _webgpu.download(made._address, source._address, self.numel()) == 0:
            raise IndexError("index out of range in self")
        return recorded(made, (self,), lambda gradient: (gradient.to(self.device),))

    def cpu(self):
        return self.to(_CPU)

    def detach(self):
        return self._view(self.shape, self._strides)

    def float(self):
        return self if self.dtype == float32 else self._mapped(6, None)

    def long(self):
        assert self.dtype != float32, "a conversion to integers is not supported"
        if self.dtype == long:
            return self
        copy = self.clone()
        return Tensor(self.shape, long, copy._address, device=self.device)


for _name in "__hash__ char cuda double get_device half int short".split():
    setattr(Tensor, _name, _staged.absent("torch.Tensor." + _name))


def _detached(value):
    return value.detach() if isinstance(value, Tensor) else value


def _parse_to(*targets, device=None, dtype=None, non_blocking=False, memory_format=None):
    """The device, type, wait and layout that the arguments of \`to\` name."""
    for target in targets:
        if isinstance(target, Tensor):
            device, dtype = target.device, target.dtype
        elif isinstance(target, _Type):
            dtype = target
        elif target is True or target is False:
            non_blocking = target
        elif target is not None:
            device = target
    assert memory_format is None, "a memory format is not supported"
    return device, dtype, non_blocking, memory_format


def _has_compatible_shallow_copy_type(one, other):
    return True


def typename(value):
    if isinstance(value, Tensor):
        return "torch.FloatTensor" if value.dtype == float32 else "torch.LongTensor" if value.dtype == long else "torch.BoolTensor"
    return _staged.type_name(value)


def _has(items, wanted):
    return any(item is wanted for item in items)


def _strides_of(shape):
    strides = []
    for axis in range(len(shape)):
        strides.append(_staged.product(shape[axis + 1:]))
    return tuple(strides)


def _strides_for(shape, strides, wanted):
    """How \`wanted\` steps through the same elements; None if no strides do."""
    found = []
    place = len(wanted) - 1
    end = len(shape)
    for axis in range(len(shape) - 1, -1, -1):
        if axis > 0 and (shape[axis - 1] is 1 or strides[axis - 1] is _staged.product((shape[axis], strides[axis]))):
            continue
        # The elements of these dimensions lie at equal distances, and dimensions of the same size can share them.
        size, covered = _staged.product(shape[axis:end]), 1
        while place >= 0 and (covered is not size or wanted[place] is 1):
            found.append(_staged.product((strides[end - 1], covered)))
            covered = _staged.product((covered, wanted[place]))
            place -= 1
        if covered is not size:
            return None
        end = axis
    return [0] * (place + 1) + list(reversed(found))


def _four(values, missing=0):
    assert len(values) <= 4, "tensors of more than four dimensions are not supported"
    return [missing] * (4 - len(values)) + list(values)


def _empty(shape, dtype=float32, place=_CPU):
    allocate = _kernels.allocate if place == _CPU else _webgpu.allocate
    return Tensor(shape, dtype, allocate(_staged.product(shape)), device=place)


def _broadcast(one, two):
    length = max(len(one), len(two))
    one = (1,) * (length - len(one)) + tuple(one)
    two = (1,) * (length - len(two)) + tuple(two)
    return tuple([second if first is 1 else first for first, second in zip(one, two)])


def _index(index, size):
    if isinstance(index, Tensor):
        assert len(index.shape) == 0 and index.dtype == long, "a tensor of indices is not supported"
        index = index.item()
    place = index + size if index < 0 else index
    if not 0 <= place < size:
        raise IndexError("index is out of bounds for the dimension")
    return place


def _part(bounds, size):
    """The start and the length of what a slice takes of a dimension."""
    start, stop = bounds.start, bounds.stop
    if isinstance(start, Tensor) and isinstance(stop, Tensor):
        (one, before), (two, behind) = [bound._sum_of or (bound._address, 0) for bound in (start, stop)]
        if one is two:
            start = start.item()
            assert 0 <= start and start + behind - before <= size, "a slice that goes over the end of a tensor is not supported"
            return start, behind - before
    start = _bound(start, size, 0)
    return start, max(_bound(stop, size, size) - start, 0)


def _bound(bound, size, otherwise):
    if isinstance(bound, Tensor):
        bound = bound.item()
    if bound is None:
        return otherwise
    return max(bound + size, 0) if bound < 0 else min(bound, size)


def _shape(size):
    return size[0] if len(size) == 1 and isinstance(size[0], (tuple, list)) else size


def empty(*size, dtype=None, device=None):
    return _empty(_shape(size), dtype or float32, _placed(device))


def zeros(*size, dtype=None, device=None):
    return empty(*size, dtype=dtype, device=device).fill_(0.0)


def ones(*size, dtype=None, device=None):
    return empty(*size, dtype=dtype, device=device).fill_(1.0)


def full(size, fill_value, *, dtype=None, device=None):
    dtype = dtype or (float32 if isinstance(fill_value, _staged.float) else long)
    return empty(size, dtype=dtype, device=device).fill_(fill_value)


def arange(start, end=None, dtype=None, device=None):
    if end is None:
        start, end = 0, start
    assert dtype is None or dtype == long, "arange of floats is not supported"
    assert end >= start, "arange downwards is not supported"
    made = _empty((end - start,), long, _placed(device))
    _kernels_of(made).count(made._address, start, end - start)
    return made


def tensor(data, dtype=None, device=None):
    shape, rows, values = [], [data], data
    while isinstance(values, (list, tuple)):
        assert len(values) > 0, "a tensor without elements is not supported"
        assert all(len(row) == len(values) for row in rows), "the lists of a tensor need the same length"
        shape.append(len(values))
        rows = [value for row in rows for value in row]
        values = values[0]
    assert not any(value is True or value is False for value in rows), "a tensor of truth values is not supported"
    has_float = any(isinstance(value, _staged.float) for value in rows)
    kind = dtype or (float32 if has_float else long)
    made = _empty(shape, kind)
    if kind == float32:
        for index, value in enumerate(rows):
            _kernels.store(made._address + 4 * index, value)
        return made.to(_placed(device))
    assert not has_float, "a tensor of integers from floats is not supported"
    for index, value in enumerate(rows):
        assert -2147483648 <= value <= 2147483647, "integers have 32 bits here"
        _kernels.store_int(made._address + 4 * index, value)
    return made.to(_placed(device))


def tril(input):
    made = input.clone()
    rows, columns = made.shape
    _kernels_of(made).lower_triangle(made._address, rows, columns)
    return made


def cat(tensors, dim=0):
    first = tensors[0]
    dim = range(len(first.shape))[dim]
    shape = list(first.shape)
    for one in tensors:
        assert len(one.shape) == len(shape), "the tensors need the same number of dimensions"
        assert all(axis == dim or one.shape[axis] == shape[axis] for axis in range(len(shape))), "the sizes of the tensors do not match"
    _kernels_of(*tensors)
    shape[dim] = sum([one.shape[dim] for one in tensors])
    made = _empty(shape, first.dtype, first.device)
    start = 0
    for one in tensors:
        made._narrow(dim, start, one.shape[dim])._put(one)
        start = start + one.shape[dim]
    sizes = [one.shape[dim] for one in tensors]

    def gradients(gradient):
        starts = [sum(sizes[:place]) for place in range(len(sizes))]
        return [gradient._narrow(dim, start, size) for start, size in zip(starts, sizes)]

    return recorded(made, tuple(tensors), gradients)


def stack(tensors, dim=0):
    return cat([one.unsqueeze(dim) for one in tensors], dim)


def matmul(one, two):
    *batch, rows, inner = one.shape
    *others, wanted, columns = two.shape
    assert inner == wanted, "the sizes of the matrices do not fit"

    def gradients(gradient):
        to_one = matmul(gradient, two.detach().transpose(-2, -1)) if one.requires_grad else None
        if not two.requires_grad:
            return to_one, None
        if len(others) == 0:
            return to_one, matmul(one.detach().reshape(-1, inner).t(), gradient.reshape(-1, columns))
        return to_one, matmul(one.detach().transpose(-2, -1), gradient)

    kernels = _kernels_of(one, two)
    made = _empty((*batch, rows, columns), float32, one.device)
    if len(others) == 0:
        kernels.matmul(made._address, one._floats(), two._floats(), _staged.product((*batch, rows)), inner, columns)
        return recorded(made, (one, two), gradients)
    assert len(batch) == len(others) and all(a == b for a, b in zip(batch, others)), "matrices with different batches are not supported"
    count = _staged.product(batch)
    kernels.matmul_batch(made._address, one._floats(), two._floats(), count, rows, inner, columns)
    return recorded(made, (one, two), gradients)


def topk(input, k, dim=-1):
    assert dim is -1 or dim is len(input.shape) - 1, "only the last dimension is supported"
    if input.device != _CPU:
        return tuple([found.to(input.device) for found in topk(input.cpu(), k, dim)])
    n = input.shape[-1]
    assert k <= n, "selected index k out of range"
    rows = _staged.product(input.shape[:-1])
    values = _empty((*input.shape[:-1], k))
    indices = _empty((*input.shape[:-1], k), long)
    _kernels.topk(values._address, indices._address, input._floats(), rows, n, k)
    return values, indices


def multinomial(input, num_samples, replacement=False):
    assert num_samples is 1, "multinomial takes one sample here"
    if input.device != _CPU:
        # With the random numbers of the CPU, so that a program gives the same on both.
        return multinomial(input.cpu(), num_samples).to(input.device)
    rows, n = input.shape
    made = _empty((rows, 1), long)
    problem = _kernels.multinomial(made._address, input._floats(), rows, n)
    if problem == 1:
        raise RuntimeError("probability tensor contains either \`inf\`, \`nan\` or element < 0")
    if problem == 2:
        raise RuntimeError("invalid multinomial distribution (sum of probabilities <= 0)")
    return made


def argmax(input, dim=None, keepdim=False):
    if dim is None:
        assert not keepdim, "argmax over all elements that keeps the dimensions is not supported"
        input, dim = input.reshape(-1), -1
    values, indices = topk(input, 1, dim)
    return indices if keepdim else indices._at((..., 0))


def exp(input):
    assert input.dtype == float32, "integers are not supported here"
    made = input.detach().clone()
    _kernels_of(made).exponentials(made._address, made.numel())
    return recorded(made, (input,), lambda gradient: (gradient * made.detach(),))


def tanh(input):
    return input.tanh()


def sigmoid(input):
    return input.sigmoid()


def sin(input):
    return input.sin()


def cos(input):
    return input.cos()


def log(input):
    return input.log()


def sqrt(input):
    return input.sqrt()


def square(input):
    return input.square()


def mean(input, dim=None, keepdim=False):
    return input.mean(dim, keepdim)


def linspace(start, end, steps, device=None):
    return arange(steps, device=device).float() * ((end - start) / (steps - 1)) + start


def rand(*size, device=None):
    return empty(*size).uniform_().to(_placed(device))


def randn(*size, device=None):
    return empty(*size).normal_().to(_placed(device))


def randint(low, high, size=None, device=None):
    if size is None:
        low, high, size = 0, low, high
    assert high > low, "random_ expects 'from' to be less than 'to'"
    made = _empty(size, long)
    _kernels.random_integers(made._address, made.numel(), low, high - low)
    return made.to(_placed(device))


def manual_seed(seed):
    _kernels.manual_seed(seed)


inference_mode = no_grad


def _begin_loop():
    """Where the memory of each device ends."""
    return _kernels.mark(), _webgpu.mark() if _staged.accelerator() else None


def _settle(starts, tensors):
    """Move the tensors that go on to the start of a loop's memory, and give the rest back."""
    tensors = [one.contiguous() for one in tensors]
    if len(tensors) > 1:
        # One may lie where another one goes to.
        tensors = [one.clone() for one in tensors]
    end, accelerator_end = starts
    settled = []
    for one in tensors:
        kernels = _kernels_of(one)
        to = end if kernels is _kernels else accelerator_end
        kernels.move(to, one._address, one.numel())
        settled.append(Tensor(one.shape, one.dtype, to, device=one.device))
        if kernels is _kernels:
            end = to + 4 * one.numel()
        else:
            accelerator_end = to + 4 * one.numel()
    _kernels.reset(end)
    if accelerator_end is not None:
        _webgpu.reset(accelerator_end)
    return settled


from torch._C._VariableFunctions import dropout, embedding, layer_norm, relu, softmax


def __getattr__(name):
    """For PyTorch's own files, which mention much that is not here."""
    return _staged.absent("torch." + name)
`;
