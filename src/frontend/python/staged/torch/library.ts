// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The part of PyTorch that evaluated programs can import, written in Python. The heavy work is in the kernels in C. */
import { FUNCTIONS } from "./functions.js";
import { INITIALIZATION } from "./initialization.js";
import { MODULES } from "./modules.js";
import { TENSORS } from "./tensors.js";

const DATACLASSES = `
import _staged


def dataclass(cls):
    fields = list(getattr(cls, "_dataclass_fields", ()))
    fields += [name for name in _staged.annotations(cls) if name not in fields]
    default = None
    for name in fields:
        if hasattr(cls, name):
            default = name
            for kind in (list, dict, set):
                if isinstance(getattr(cls, name), kind):
                    raise ValueError(
                        f"mutable default <class '{kind.__name__}'> for field {name} is not allowed: use default_factory"
                    )
        elif default:
            raise TypeError(f"non-default argument '{name}' follows default argument '{default}'")

    def __init__(self, *values, **keywords):
        assert len(values) <= len(fields), "too many values for the dataclass"
        assert all(name in fields[len(values):] for name in keywords), "a wrong or repeated field of the dataclass"
        for name, value in zip(fields, values):
            setattr(self, name, value)
        for name in fields[len(values):]:
            assert name in keywords or hasattr(cls, name), "a field of the dataclass has no value"
            setattr(self, name, keywords[name] if name in keywords else getattr(cls, name))
        if hasattr(self, "__post_init__"):
            self.__post_init__()

    def __repr__(self):
        return self.__class__.__qualname__ + "(" + ", ".join([f"{name}={getattr(self, name)!r}" for name in fields]) + ")"

    def __eq__(self, other):
        return isinstance(other, cls) and other.__class__ is self.__class__ and [
            getattr(self, name) for name in fields
        ] == [getattr(other, name) for name in fields]

    cls._dataclass_fields = tuple(fields)
    for method in (__init__, __repr__, __eq__):
        if not _staged.defines(cls, method.__name__):
            setattr(cls, method.__name__, method)
    return cls
`;

const ACCELERATOR = `
import _staged
import torch


def is_available():
    return _staged.accelerator() is not None


def current_accelerator():
    return torch.device(_staged.accelerator()) if is_available() else None


def device_count():
    return 1 if is_available() else 0
`;

/** The graphics processor of a browser is none that CUDA drives. */
const CUDA = `
def is_available():
    return False


def device_count():
    return 0
`;

export const TORCH: ReadonlyMap<string, string> = new Map([
  ["torch", TENSORS],
  ["torch.accelerator", ACCELERATOR],
  ["torch.cuda", CUDA],
  ["torch.nn", MODULES],
  ["torch.nn.functional", FUNCTIONS],
  ["torch.nn.init", INITIALIZATION],
  ["dataclasses", DATACLASSES],
]);
