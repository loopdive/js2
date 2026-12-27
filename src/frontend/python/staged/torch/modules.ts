// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `torch.nn`: the modules a model is made of. */
export const MODULES = `import math

import _staged

import torch
from torch import Tensor
from torch.nn import functional
from torch.nn import init


class Parameter(Tensor):
    def __init__(self, data, requires_grad=True):
        super().__init__(data.shape, data.dtype, data._address, data._strides, data._storage, data.device)
        self.requires_grad = requires_grad


def _joined(prefix, name):
    return prefix + "." + name if prefix else name


def _add_once(found, name, value):
    if any(value is other for _, other in found):
        return False
    found.append((name, value))
    return True


class Module:
    training = True

    def __init__(self):
        self._persistent = []

    def __call__(self, *args, **keywords):
        return self.forward(*args, **keywords)

    def register_buffer(self, name, tensor, persistent=True):
        setattr(self, name, tensor)
        if persistent:
            self._persistent.append(name)

    def register_parameter(self, name, parameter):
        setattr(self, name, parameter)

    def add_module(self, name, module):
        setattr(self, name, module)

    def _own(self, kind):
        return [(name, value) for name, value in _staged.attributes(self).items() if isinstance(value, kind)]

    def named_children(self):
        found = []
        for name, module in self._own(Module):
            _add_once(found, name, module)
        return found

    def children(self):
        return [module for _, module in self.named_children()]

    def _visit(self, found, prefix, once):
        """Itself and all modules in it, each once or under each of its names."""
        if once and not _add_once(found, prefix, self):
            return found
        if not once:
            found.append((prefix, self))
        for name, module in self._own(Module):
            module._visit(found, _joined(prefix, name), once)
        return found

    def named_modules(self):
        return self._visit([], "", True)

    def modules(self):
        return [module for _, module in self.named_modules()]

    def named_parameters(self):
        found = []
        for prefix, module in self.named_modules():
            for name, parameter in module._own(Parameter):
                _add_once(found, _joined(prefix, name), parameter)
        return found

    def parameters(self):
        return [parameter for _, parameter in self.named_parameters()]

    def state_dict(self):
        found = {}
        for prefix, module in self._visit([], "", False):
            buffers = [(name, getattr(module, name)) for name in module._persistent]
            for name, tensor in module._own(Parameter) + buffers:
                if tensor is not None:
                    found[_joined(prefix, name)] = tensor
        return found

    def load_state_dict(self, state, strict=True):
        own = self.state_dict()
        assert not strict or set(own.keys()) == set(state.keys()), "the names in the state do not fit the module"
        for name, value in state.items():
            if name in own:
                own[name].copy_(value)

    def apply(self, function):
        for module in self.children():
            module.apply(function)
        function(self)
        return self

    def train(self, mode=True):
        for module in self.modules():
            module.training = mode
        return self

    def eval(self):
        return self.train(False)

    def to(self, target):
        for module in self.modules():
            for _, tensor in module._own(Tensor):
                tensor._move(target)
        return self

    def cpu(self):
        return self.to("cpu")


class ModuleList(Module):
    def __init__(self, modules=()):
        super().__init__()
        self._count = 0
        for module in modules:
            self.append(module)

    def append(self, module):
        setattr(self, str(self._count), module)
        self._count += 1
        return self

    def __len__(self):
        return self._count

    def __iter__(self):
        return iter(self.children())

    def __getitem__(self, index):
        return self.children()[index]


class Sequential(ModuleList):
    def __init__(self, *modules):
        super().__init__(modules)

    def forward(self, input):
        for module in self:
            input = module(input)
        return input


class ModuleDict(Module):
    def __init__(self, modules=None):
        super().__init__()
        for name, module in (modules or {}).items():
            setattr(self, name, module)

    def __getitem__(self, name):
        return getattr(self, name)

    def __contains__(self, name):
        return hasattr(self, name)


class Linear(Module):
    def __init__(self, in_features, out_features, bias=True, device=None, dtype=None):
        super().__init__()
        self.in_features = in_features
        self.out_features = out_features
        self.weight = Parameter(torch.empty(out_features, in_features, device=device))
        self.bias = Parameter(torch.empty(out_features, device=device)) if bias else None
        bound = 1 / math.sqrt(in_features)
        init.uniform_(self.weight, -bound, bound)
        if bias:
            init.uniform_(self.bias, -bound, bound)

    def forward(self, input):
        return functional.linear(input, self.weight, self.bias)


class Embedding(Module):
    def __init__(self, num_embeddings, embedding_dim, device=None, dtype=None):
        super().__init__()
        self.num_embeddings = num_embeddings
        self.embedding_dim = embedding_dim
        self.weight = Parameter(torch.empty(num_embeddings, embedding_dim, device=device))
        init.normal_(self.weight)

    def forward(self, input):
        return functional.embedding(input, self.weight)


class LayerNorm(Module):
    def __init__(self, normalized_shape, eps=1e-5, elementwise_affine=True, bias=True):
        super().__init__()
        self.normalized_shape = normalized_shape if isinstance(normalized_shape, tuple) else (normalized_shape,)
        self.eps = eps
        self.weight = Parameter(torch.ones(self.normalized_shape)) if elementwise_affine else None
        self.bias = Parameter(torch.zeros(self.normalized_shape)) if elementwise_affine and bias else None

    def forward(self, input):
        return functional.layer_norm(input, self.normalized_shape, self.weight, self.bias, self.eps)


class Dropout(Module):
    def __init__(self, p=0.5, inplace=False):
        super().__init__()
        self.p = p

    def forward(self, input):
        return functional.dropout(input, self.p, self.training)


class Identity(Module):
    def forward(self, input):
        return input


class GELU(Module):
    def __init__(self, approximate="none"):
        super().__init__()
        self.approximate = approximate

    def forward(self, input):
        return functional.gelu(input, self.approximate)


class ReLU(Module):
    def forward(self, input):
        return functional.relu(input)


class Softmax(Module):
    def __init__(self, dim=None):
        super().__init__()
        self.dim = dim

    def forward(self, input):
        return functional.softmax(input, self.dim)
`;
