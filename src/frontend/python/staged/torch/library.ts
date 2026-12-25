// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The part of PyTorch that evaluated programs can import, written in Python. The heavy work is in the kernels in C. */
import { FUNCTIONS } from "./functions.js";
import { INITIALIZATION } from "./initialization.js";
import { MODULES } from "./modules.js";
import { TENSORS } from "./tensors.js";

const DATACLASSES = `
def dataclass(cls):
    names = cls.__annotations__
    default = None
    for name in names:
        if hasattr(cls, name):
            default = name
        elif default:
            raise TypeError(f"non-default argument '{name}' follows default argument '{default}'")

    def __init__(self, *values, **keywords):
        assert len(values) <= len(names), "too many values for the dataclass"
        for name, value in zip(names, values):
            setattr(self, name, value)
        for name in names[len(values):]:
            if name in keywords:
                setattr(self, name, keywords[name])
            else:
                assert hasattr(cls, name), "a field of the dataclass has no value"
                setattr(self, name, getattr(cls, name))
        assert all(name in names for name in keywords), "the dataclass has no such field"

    cls.__init__ = __init__
    return cls
`;

export const TORCH: ReadonlyMap<string, string> = new Map([
  ["torch", TENSORS],
  ["torch.nn", MODULES],
  ["torch.nn.functional", FUNCTIONS],
  ["torch.nn.init", INITIALIZATION],
  ["dataclasses", DATACLASSES],
]);
