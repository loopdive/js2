// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
export const WEAKREF = `
import _staged
from _weakrefset import WeakSet

class ReferenceType:
    __slots__ = ()
    def __new__(cls, /, *args, **kwargs):
        if not args:
            raise TypeError("__new__ expected at least 1 argument, got 0")
        if len(args) > 2:
            raise TypeError(f"__new__ expected at most 2 arguments, got {len(args)}")
        if kwargs:
            raise TypeError("ref() takes no keyword arguments")
        object = args[0]
        callback = args[1] if len(args) == 2 else None
        result = _staged.weak_reference(cls, object, callback)
        if result is None:
            raise TypeError(f"cannot create weak reference to '{type(object).__name__}' object")
        return result
    def __call__(self, /, *args, **kwargs):
        if kwargs:
            raise TypeError("weakref() takes no keyword arguments")
        if args:
            raise TypeError(f"weakref expected 0 arguments, got {len(args)}")
        return _staged.weak_target(self)
    @property
    def __callback__(self):
        return self._callback
    def __eq__(self, other):
        if not isinstance(other, ReferenceType):
            return NotImplemented
        a, b = self(), other()
        if a is None or b is None:
            return self is other
        return a == b

ref = ReferenceType

def _target(proxy):
    value = _staged.weak_target(proxy)
    if value is None:
        raise ReferenceError("weakly-referenced object no longer exists")
    return value

class ProxyType:
    __slots__ = ()
    __hash__ = None
    def __getattr__(self, name):
        return getattr(_target(self), name)
    def __iter__(self):
        return iter(_target(self))
    def __next__(self):
        return next(_target(self))
    def __bool__(self):
        return bool(_target(self))
    def __len__(self):
        return len(_target(self))
    def __getitem__(self, key):
        return _target(self)[key]
    def __str__(self):
        return str(_target(self))
    def __eq__(self, other):
        return _target(self) == other

class CallableProxyType(ProxyType):
    __slots__ = ()
    def __call__(self, /, *args, **kwargs):
        return _target(self)(*args, **kwargs)

ProxyTypes = (ProxyType, CallableProxyType)

def proxy(object, callback=None, /):
    cls = CallableProxyType if callable(object) else ProxyType
    result = _staged.weak_reference(cls, object, callback)
    if result is None:
        raise TypeError(f"cannot create weak reference to '{type(object).__name__}' object")
    return result

class _WeakMapping:
    def __init__(self, other=None):
        self._entries = {}
        if other is not None:
            self.update(other)

    def get(self, obj, default=None):
        try:
            return self[obj]
        except KeyError:
            return default

    def __contains__(self, obj):
        try:
            self[obj]
        except KeyError:
            return False
        return True

    def pop(self, obj, *default):
        try:
            value = self[obj]
        except KeyError:
            if default:
                return default[0]
            raise
        del self[obj]
        return value

    def clear(self):
        self._entries.clear()

    def update(self, other=(), /, **kwargs):
        for key, value in dict(other, **kwargs).items():
            self[key] = value

    def items(self):
        return self._live()

    def keys(self):
        return (key for key, value in self._live())

    def values(self):
        return (value for key, value in self._live())

    def __iter__(self):
        return self.keys()

    def __len__(self):
        return sum(1 for _ in self._live())


class WeakKeyDictionary(_WeakMapping):
    def _live(self):
        for ident, (key, value) in list(self._entries.items()):
            target = key()
            if target is None:
                self._entries.pop(ident, None)
            else:
                yield target, value

    def _key(self, obj):
        for target, value in self._live():
            if target is obj or target == obj:
                return id(target)
        raise KeyError(obj)

    def __setitem__(self, obj, value):
        try:
            index = self._key(obj)
        except KeyError:
            self._entries[id(obj)] = (ref(obj), value)
        else:
            self._entries[index] = (self._entries[index][0], value)

    def __getitem__(self, obj):
        return self._entries[self._key(obj)][1]

    def __delitem__(self, obj):
        del self._entries[self._key(obj)]


class WeakValueDictionary(_WeakMapping):
    def _live(self):
        pairs=[]
        for key, reference in list(self._entries.items()):
            value = reference()
            if value is not None:
                pairs.append((key,value))
            elif self._entries.get(key) is reference:
                del self._entries[key]
        return iter(pairs)
    def __getitem__(self, key):
        if key not in self._entries: raise KeyError(key)
        value = self._entries[key]()
        if value is None:
            del self._entries[key]
            raise KeyError(key)
        return value
    def __setitem__(self, key, value):
        self._entries[key] = ref(value)
    def __delitem__(self, key):
        self[key]
        del self._entries[key]
    def valuerefs(self):
        return list(self._entries.values())

def getweakrefcount(object, /):
    return len(getweakrefs(object))

def getweakrefs(object, /):
    return _staged.weak_refs(object)
`;
