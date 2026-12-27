// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `torch._C`: the operations on tensors that PyTorch has in C++, here on the kernels. */
export const OPERATIONS = `import _staged
from torch import _empty, _kernels_of


def _rows(input):
    """How many rows the last dimension has."""
    return _staged.product(input.shape[:-1])


def _present(*tensors):
    return [one for one in tensors if one is not None]


def _last(input, dim):
    assert dim is -1 or dim is len(input.shape) - 1, "only the last dimension is supported"


def linear(input, weight, bias=None):
    columns, inner = weight.shape
    assert input.shape[-1] == inner, "the sizes of the matrices do not fit"
    made = _empty((*input.shape[:-1], columns), place=input.device)
    offsets = bias._floats() if bias is not None else 0
    _kernels_of(input, weight, *_present(bias)).linear(made._address, input._floats(), weight._floats(), offsets, _rows(input), inner, columns)
    return made


def embedding(weight, input, padding_idx=-1, scale_grad_by_freq=False, sparse=False):
    count, size = weight.shape
    made = _empty((*input.shape, size), place=input.device)
    if _kernels_of(weight, input).embedding(made._address, input._integers(), weight._floats(), input.numel(), count, size) == 0:
        raise IndexError("index out of range in self")
    return made


def layer_norm(input, normalized_shape, weight=None, bias=None, eps=1e-5, cudnn_enable=True):
    assert len(normalized_shape) == 1 and input.shape[-1] == normalized_shape[0], "layer_norm takes the last dimension alone"
    made = _empty(input.shape, place=input.device)
    scales = weight._floats() if weight is not None else 0
    offsets = bias._floats() if bias is not None else 0
    _kernels_of(input, *_present(weight, bias)).layer_norm(made._address, input._floats(), scales, offsets, _rows(input), input.shape[-1], eps)
    return made


def softmax(input, dim, dtype=None):
    assert dtype is None or dtype is input.dtype, "a conversion between types is not supported"
    _last(input, dim)
    made = _empty(input.shape, place=input.device)
    _kernels_of(input).softmax(made._address, input._floats(), _rows(input), input.shape[-1])
    return made


def gelu(input, approximate="none"):
    made = _empty(input.shape, place=input.device)
    kernels = _kernels_of(input)
    apply = kernels.gelu if approximate == "none" else kernels.gelu_tanh
    apply(made._address, input._floats(), input.numel())
    return made


def relu(input):
    made = _empty(input.shape, place=input.device)
    _kernels_of(input).relu(made._address, input._floats(), input.numel())
    return made


def dropout(input, p, train):
    assert p is 0 or p is 0.0 or not train, "dropout in training is not supported"
    return input


def cross_entropy_loss(input, target, weight=None, reduction=1, ignore_index=-100, label_smoothing=0.0):
    assert weight is None and reduction is 1 and label_smoothing is 0.0, "only the mean without weights and smoothing is supported"
    kernels = _kernels_of(input, target)
    if input.device.type != "cpu":
        return cross_entropy_loss(input.cpu(), target.cpu(), ignore_index=ignore_index).to(input.device)
    rows, classes = input.shape
    made = _empty(())
    if kernels.cross_entropy(made._address, input._floats(), target._integers(), rows, classes, ignore_index) == 0:
        raise IndexError("Target is out of bounds.")
    return made


def scaled_dot_product_attention(query, key, value, attn_mask=None, dropout_p=0.0, is_causal=False, scale=None, enable_gqa=False):
    assert scale is None and not enable_gqa, "attention with a scale or with groups is not supported"
    assert attn_mask is None and (dropout_p is 0 or dropout_p is 0.0), "attention with a mask or dropout is not supported"
    *batch, rows, size = query.shape
    columns, width = key.shape[-2], value.shape[-1]
    made = _empty((*batch, rows, width), place=query.device)
    _kernels_of(query, key, value).attention(
        made._address, query._floats(), key._floats(), value._floats(),
        _staged.product(batch), rows, columns, size, width, 1 if is_causal else 0,
    )
    return made
`;
