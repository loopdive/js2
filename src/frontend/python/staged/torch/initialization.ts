// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `torch.nn.init`: the random numbers and constants that parameters start with. */
export const INITIALIZATION = `import _kernels


def _all(tensor):
    """The address of its elements, if nothing else lies between them."""
    assert tensor.device.type == "cpu", "random numbers are made on the CPU: move the tensor afterwards"
    assert tensor.is_contiguous(), "random numbers for a part of a tensor are not supported"
    return tensor._floats()


def uniform_(tensor, a=0.0, b=1.0, generator=None):
    _kernels.uniform(_all(tensor), tensor.numel(), a, b)
    return tensor


def normal_(tensor, mean=0.0, std=1.0, generator=None):
    _kernels.normal(_all(tensor), tensor.numel(), mean, std)
    return tensor


def constant_(tensor, val):
    return tensor.fill_(val)


def zeros_(tensor):
    return tensor.fill_(0.0)


def ones_(tensor):
    return tensor.fill_(1.0)
`;
