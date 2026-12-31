// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The object protocol of _ast. Lists and expression contexts belong to each node. */
import { AST_NODES } from "../../../../stdlib/generated/python-ast.js";

export const AST_TYPES =
  `
PyCF_ALLOW_TOP_LEVEL_AWAIT = 8192
PyCF_ONLY_AST = 1024
PyCF_TYPE_COMMENTS = 4096
PyCF_OPTIMIZED_AST = 33792

class AST:
    __module__ = "ast"
    _fields = __match_args__ = _attributes = _sequences = ()

    def __init__(self, /, *args, **kwargs):
        cls = type(self).__name__
        n = len(self._fields)
        if len(args) > n:
            suffix = "" if n == 1 else "s"
            raise TypeError(f"{cls} constructor takes at most {n} positional argument{suffix}")
        for key, value in zip(self._fields, args):
            if key in kwargs:
                raise TypeError(f"{cls} got multiple values for argument '{key}'")
            setattr(self, key, value)
        for key, value in kwargs.items():
            setattr(self, key, value)
        for key in self._sequences:
            if key not in self.__dict__:
                setattr(self, key, [])
        if "ctx" in self._fields and "ctx" not in self.__dict__:
            self.ctx = Load()

    def __repr__(self):
        args = ", ".join(f"{key}={getattr(self, key)!r}" for key in self._fields)
        return f"{type(self).__name__}({args})"

` + AST_NODES;
