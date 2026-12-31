// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A separate current context per evaluation. Tokens belong to exactly one context and variable. */
export const CONTEXT_VARS = `
class Context:
    __slots__ = ("_values", "_entered")
    def __init__(self):
        self._values = {}
        self._entered = False
    def copy(self):
        result = Context()
        result._values = self._values.copy()
        return result
    def run(self, callable, /, *args, **kw):
        global _current
        if self._entered:
            raise RuntimeError("cannot enter context: context is already entered")
        self._entered = True
        previous = _current
        _current = self
        try:
            return callable(*args, **kw)
        finally:
            _current = previous
            self._entered = False
    def _check(self, key):
        if not isinstance(key,ContextVar):
            raise TypeError("a ContextVar key was expected")
    def __getitem__(self, key):
        self._check(key)
        if key not in self._values: raise KeyError(key)
        return self._values[key]
    def __contains__(self, key):
        self._check(key)
        return key in self._values
    def get(self, key, default=None, /):
        self._check(key)
        return self._values.get(key,default)
    def __len__(self): return len(self._values)
    def __iter__(self): return iter(self._values)
    def keys(self): return iter(self._values)
    def values(self): return iter(self._values.values())
    def items(self): return iter(self._values.items())
    def __eq__(self, other):
        if not isinstance(other, Context): return NotImplemented
        return self._values == other._values

_current = Context()

def copy_context(): return _current.copy()

_creation_key = object()
class Token:
    __slots__ = ("_var", "_old", "_present", "_context", "_used")
    MISSING = object()
    def __init__(self, *args, **kwargs):
        if len(args)!=3 or args[0] is not _creation_key or kwargs:
            raise RuntimeError("Tokens can only be created by ContextVars")
        _, var, context = args
        self._var = var
        self._present = var in context
        self._old = context.get(var, Token.MISSING)
        self._context = context
        self._used = False
    @property
    def var(self): return self._var
    @property
    def old_value(self): return self._old
    def __enter__(self): return self
    def __exit__(self, *exc): self._var.reset(self)

_omitted = object()
class ContextVar:
    __slots__ = ("_name", "_default")
    def __init__(self, name, /, *, default=_omitted):
        if not isinstance(name,str): raise TypeError("context variable name must be a str")
        self._name = name
        self._default = default
    @property
    def name(self): return self._name
    def get(self, default=_omitted, /):
        if self in _current: return _current[self]
        if default is not _omitted: return default
        if self._default is not _omitted: return self._default
        raise LookupError(self)
    def set(self, value, /):
        token = Token(_creation_key, self, _current)
        _current._values[self] = value
        return token
    def reset(self, token, /):
        if not isinstance(token, Token): raise TypeError("expected a token")
        if token._used: raise RuntimeError("Token has already been used once")
        if token._var is not self: raise ValueError("Token was created by a different ContextVar")
        if token._context is not _current: raise ValueError("Token was created in a different Context")
        token._used = True
        if not token._present:
            _current._values.pop(self, None)
        else:
            _current._values[self] = token._old
`;
