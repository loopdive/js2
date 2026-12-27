// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The second part of the module `torch`: the functions that make tensors and calculate with them. */
export const FUNCTIONS = `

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


_IN_LOOPS = Tensor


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
