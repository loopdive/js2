// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `torch.nn.init`: the random numbers and constants that parameters start with. */
export const INITIALIZATION = `import _kernels as _k


def uniform_(tensor, a=0.0, b=1.0, generator=None):
    _k.uniform(tensor._address, tensor.numel(), a, b)
    return tensor


def normal_(tensor, mean=0.0, std=1.0, generator=None):
    assert tensor.numel() >= 16, "normal_ of less than 16 elements is not supported"
    _k.normal(tensor._address, tensor.numel(), mean, std)
    return tensor


def constant_(tensor, val):
    return tensor.fill_(val)


def zeros_(tensor):
    return tensor.fill_(0.0)


def ones_(tensor):
    return tensor.fill_(1.0)
`;
