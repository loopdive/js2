// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `torch.nn.functional` */
export const FUNCTIONS = `import _kernels as _k
import _staged
from torch import _empty


def _rows(input):
    """How many rows the last dimension has."""
    return _staged.product(input.shape[:-1])


def _last(input, dim):
    assert dim is -1 or dim is len(input.shape) - 1, "only the last dimension is supported"


def linear(input, weight, bias=None):
    columns, inner = weight.shape
    assert input.shape[-1] == inner, "the sizes of the matrices do not fit"
    made = _empty((*input.shape[:-1], columns))
    offsets = bias._address if bias is not None else 0
    _k.linear(made._address, input.contiguous()._address, weight.contiguous()._address, offsets, _rows(input), inner, columns)
    return made


def embedding(input, weight):
    count, size = weight.shape
    made = _empty((*input.shape, size))
    if _k.embedding(made._address, input.contiguous()._address, weight.contiguous()._address, input.numel(), count, size) == 0:
        raise IndexError("index out of range in self")
    return made


def layer_norm(input, normalized_shape, weight=None, bias=None, eps=1e-5):
    assert len(normalized_shape) == 1 and input.shape[-1] == normalized_shape[0], "layer_norm takes the last dimension alone"
    made = _empty(input.shape)
    scales = weight._address if weight is not None else 0
    offsets = bias._address if bias is not None else 0
    _k.layer_norm(made._address, input.contiguous()._address, scales, offsets, _rows(input), input.shape[-1], eps)
    return made


def softmax(input, dim=None, dtype=None):
    _last(input, dim)
    made = _empty(input.shape)
    _k.softmax(made._address, input.contiguous()._address, _rows(input), input.shape[-1])
    return made


def gelu(input, approximate="none"):
    made = _empty(input.shape)
    apply = _k.gelu if approximate == "none" else _k.gelu_tanh
    apply(made._address, input.contiguous()._address, input.numel())
    return made


def relu(input):
    made = _empty(input.shape)
    _k.relu(made._address, input.contiguous()._address, input.numel())
    return made


def dropout(input, p=0.5, training=True, inplace=False):
    assert p is 0 or p is 0.0 or not training, "dropout in training is not supported"
    return input


def cross_entropy(input, target, ignore_index=-100):
    rows, classes = input.shape
    made = _empty(())
    if _k.cross_entropy(made._address, input.contiguous()._address, target.contiguous()._address, rows, classes, ignore_index) == 0:
        raise IndexError("Target is out of bounds.")
    return made


def scaled_dot_product_attention(query, key, value, attn_mask=None, dropout_p=0.0, is_causal=False):
    assert attn_mask is None and (dropout_p is 0 or dropout_p is 0.0), "attention with a mask or dropout is not supported"
    *batch, rows, size = query.shape
    columns, width = key.shape[-2], value.shape[-1]
    made = _empty((*batch, rows, width))
    _k.attention(
        made._address, query.contiguous()._address, key.contiguous()._address, value.contiguous()._address,
        _staged.product(batch), rows, columns, size, width, 1 if is_causal else 0,
    )
    return made
`;
