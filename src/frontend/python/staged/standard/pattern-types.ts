// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Value and sequence types used by structural patterns and ordinary Python code. */
import { ENUM_NAMESPACE, ENUM_LOOKUP, ENUM_NEXT, FLAG_NEXT } from "../../../../stdlib/generated/python-enum.js";
import { ENUM_CONVERT } from "../../../../stdlib/generated/python-introspection.js";
import { ENUM_METHODS } from "../../../../stdlib/generated/python-collections.js";

export const ENUM = `
import _staged

import sys
${ENUM_NAMESPACE}
def _lookup_member(cls, value):
    try:
        return cls._value2member_map_.get(value)
    except TypeError:
        for member in cls._member_map_.values():
            if member._value_ == value:
                return member

def _enum_body(meta, name, bases, namespace):
    if not isinstance(namespace, EnumDict):
        # _simple_enum receives an already executed class. Plain constants
        # need no class-body hooks. Replay richer declarations in EnumDict.
        members = []
        for key, value in namespace.items():
            if key.startswith('_') and key.endswith('_') and key != '_ignore_':
                continue
            if type(value) not in (int, str, bytes, float) or key.startswith('_'):
                prepared = meta.__prepare__(name, bases)
                prepared.update(namespace)
                namespace = prepared
                break
            members.append(key)
        else:
            return namespace.copy(), members
    return dict(namespace.items()), namespace.member_names

def _enum_member(cls, key, value, factory):
    if factory:
        args = value if isinstance(value, tuple) else (value,)
        member = factory(cls, *args)
        if not hasattr(member, "_value_"):
            member._value_ = value
        value = member._value_
    canonical = _lookup_member(cls, value)
    if canonical is not None:
        return canonical
    if not factory:
        member = _staged.enum_member(cls, value)
        member._value_ = value
    member._name_ = key
    try:
        cls._value2member_map_[value] = member
    except TypeError:
        pass
    return member

class EnumType(type):
${ENUM_CONVERT}
${ENUM_LOOKUP}
    @classmethod
    def __prepare__(meta, name, bases):
        namespace = EnumDict(name)
        for base in bases:
            if isinstance(base, EnumType):
                if base._member_names_:
                    raise TypeError(f"<enum '{name}'> cannot extend {base!r}")
                namespace["_generate_next_value_"] = base._generate_next_value_
        return namespace

    def __new__(meta, name, bases, namespace):
        body, members = _enum_body(meta, name, bases, namespace)
        for key in body.pop("_ignore_", []):
            body.pop(key, None)
        generate = body.get("_generate_next_value_")
        if generate is not None and not isinstance(generate, staticmethod):
            body["_generate_next_value_"] = staticmethod(generate)
        cls = type.__new__(meta, name, bases, body)
        cls._member_map_ = {}
        cls._member_names_ = []
        cls._value2member_map_ = {}
        is_flag = members and issubclass(cls, IntFlag)
        factory = body.get("__new__")
        for key in members:
            value = body[key]
            if key in ("mro", ""):
                raise ValueError(f"invalid enum member name(s) {key!r}")
            member = _enum_member(cls, key, value, factory)
            if member._name_ == key and (not is_flag or _is_single_bit(member._value_)):
                cls._member_names_.append(key)
            cls._member_map_[key] = member
            setattr(cls, key, member)
        if factory and cls._member_map_:
            cls.__new_member__ = factory
            cls.__new__ = Enum.__new__
        return cls

    @property
    def __members__(cls):
        return cls._member_map_.copy()

    def __repr__(cls):
        kind = 'flag' if issubclass(cls, IntFlag) else 'enum'
        return f"<{kind} '{cls.__name__}'>"

EnumMeta = EnumType

class Enum(metaclass=EnumType):
${ENUM_NEXT}
    def __new__(cls, value):
        if type(value) is cls:
            return value
        member = _lookup_member(cls, value)
        if member is not None:
            return member
        raise ValueError(f"{value!r} is not a valid {cls.__name__}")

${ENUM_METHODS}

Enum._value_repr_ = None

class IntEnum(int, Enum):
    def __new__(cls, value):
        return Enum.__new__(cls, value)

    def __str__(self):
        return str(self.value)

KEEP = "keep"

class IntFlag(IntEnum):
${FLAG_NEXT}
    def __new__(cls, value):
        if not isinstance(value, int):
            raise ValueError(f"{value!r} is not a valid {cls.__name__}")
        member = _lookup_member(cls, value)
        if member is not None:
            return member
        member = _staged.enum_member(cls, int(value))
        member._value_ = int(value)
        member._name_ = None
        return member

    def __invert__(self):
        mask = self.value
        for member in type(self)._member_map_.values():
            mask |= member.value
        width = 1
        while width <= mask:
            width <<= 1
        return type(self)(~self.value & (width - 1))

    def __or__(self, other):
        return type(self)(self.value | int(other))

    __ror__ = __or__

    def __and__(self, other):
        return type(self)(self.value & int(other))

    __rand__ = __and__

    def __xor__(self, other):
        return type(self)(self.value ^ int(other))

    __rxor__ = __xor__

def _simple_enum(etype, *, boundary=KEEP):
    def convert(cls):
        body = dict(cls.__dict__)
        body.pop("__dict__", None)
        body.pop("__weakref__", None)
        return EnumType(cls.__name__, (etype,), body)
    return convert

def _global_repr(self):
    cls = type(self)
    module = cls.__module__.split(".")[-1]
    if self.name is not None:
        return module + "." + self.name
    remaining = self.value
    parts = []
    for member in cls._member_map_.values():
        n = member.value
        if n and n & remaining == n:
            parts.append(module + "." + member.name)
            remaining ^= n
    if remaining:
        parts.append(cls._numeric_repr_(remaining))
    return "|".join(parts)

def global_enum(cls):
    module = _staged.defining_module(cls.__module__)
    cls.__repr__ = _global_repr
    for name, value in cls._member_map_.items():
        setattr(module, name, value)
    return cls
`;

export const ARRAY = `
from _collections_abc import MutableSequence
from _struct import Struct
from operator import index as _index

typecodes = "bBhHiIlLqQfd"

class array(MutableSequence):
    def __init__(self, typecode, initializer=(), /):
        if not isinstance(typecode, str) or len(typecode) != 1:
            raise TypeError("array() argument 1 must be a unicode character")
        if typecode not in typecodes:
            raise ValueError("bad typecode")
        self._typecode = typecode
        self._layout = Struct("=" + typecode)
        self._data = bytearray()
        if isinstance(initializer, (bytes, bytearray)):
            self.frombytes(initializer)
        else:
            self.extend(initializer)

    @property
    def typecode(self):
        return self._typecode

    @property
    def itemsize(self):
        return self._layout.size

    def __len__(self):
        return len(self._data) // self.itemsize

    def __iter__(self):
        i = 0
        while i < len(self):
            yield self[i]
            i += 1

    def _offset(self, index):
        index = _index(index)
        if index < 0: index += len(self)
        if not 0 <= index < len(self): raise IndexError("array index out of range")
        return index * self.itemsize

    def __getitem__(self, index):
        if isinstance(index, slice):
            return array(self.typecode, self.tolist()[index])
        return self._layout.unpack_from(self._data, self._offset(index))[0]

    def _replace(self, items):
        self._data[:] = b"".join([self._layout.pack(x) for x in items])

    def __setitem__(self, index, item):
        if isinstance(index, slice):
            if not isinstance(item, array) or item.typecode != self.typecode:
                raise TypeError("can only assign array of same kind to array slice")
            items = self.tolist()
            items[index] = item.tolist()
            self._replace(items)
        else:
            start = self._offset(index)
            self._data[start:start+self.itemsize] = self._layout.pack(item)

    def __delitem__(self, index):
        items = self.tolist()
        del items[index]
        self._replace(items)

    def insert(self, index, item):
        items = self.tolist()
        items.insert(index, item)
        self._replace(items)

    def append(self, item):
        self._data.extend(self._layout.pack(item))

    def extend(self, items):
        if isinstance(items, array):
            if self.typecode != items.typecode: raise TypeError("can only extend with array of same kind")
            self._data.extend(items._data)
        else:
            for item in items:
                self.append(item)

    def frombytes(self, data):
        data = memoryview(data).tobytes()
        if len(data) % self.itemsize:
            raise ValueError("bytes length not a multiple of item size")
        self._data.extend(data)

    def tobytes(self):
        return bytes(self._data)

    def tolist(self):
        return [self[i] for i in range(len(self))]

    def __eq__(self, other):
        if not isinstance(other, array): return NotImplemented
        return self.tolist() == other.tolist()

ArrayType = array
`;
