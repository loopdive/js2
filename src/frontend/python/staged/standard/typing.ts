// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Value } from "../values.js";

/** Runtime-checkable Supports* protocols inspect the MRO without invoking descriptors. */
const numericSlots: Readonly<Record<string, readonly string[]>> = {
  int: ["__int__", "__float__", "__index__", "__round__", "__abs__"],
  float: ["__int__", "__float__", "__round__", "__abs__"],
  complex: ["__complex__", "__abs__"],
  bytes: ["__bytes__"],
};

export function supportsMethod(type: Value, name: string, instance?: Value): boolean {
  const hasSlot = (kind: string) => numericSlots[kind === "bool" ? "int" : kind]?.includes(name) ?? false;
  if (type.kind === "builtin" && hasSlot(type.name)) return true;
  if (type.kind === "class") {
    for (const base of type.order) {
      const field = base.cells.get(name);
      if (field) {
        if (field.kind !== "none") return true;
        break;
      }
      if (base.builtin && hasSlot(base.name)) return true;
    }
  }
  const own = instance?.kind === "instance" ? instance.cells.get(name) : undefined;
  return !!own && own.kind !== "none";
}

/** `typing` and `typing_extensions`: annotation names and distinct type parameters. */
import { TYPED_NAMED_TUPLE } from "../../../../stdlib/generated/python-containers.js";

const ANNOTATIONS = `Any Callable ClassVar Concatenate Final Iterable Iterator Literal Mapping NoReturn Optional
Self Sequence TypeAlias Union Annotated Dict List Set Tuple Type Never Required NotRequired ReadOnly DefaultDict Match Pattern`.split(
  /\s+/,
);

export const TYPING = `
import _staged

TYPE_CHECKING = False
${ANNOTATIONS.map((name) => `${name} = _staged.annotation("${name}")`).join("\n")}


TypeVar = _staged.typing_type("TypeVar")
TypeVarTuple = _staged.typing_type("TypeVarTuple")
ParamSpec = _staged.typing_type("ParamSpec")
TypeAliasType = _staged.typing_type("TypeAliasType")
Unpack = _staged.annotation("Unpack")
NoDefault = object()


def get_origin(tp):
    origin = _staged.type_origin(tp)
    base = tp if origin is None else origin
    if base is DefaultDict:
        from collections import defaultdict
        return defaultdict
    if base is Match or base is Pattern:
        import re
        return re.Match if base is Match else re.Pattern
    return origin


def get_args(tp):
    return getattr(tp, "__args__", ())


def get_type_hints(obj, globalns=None, localns=None, include_extras=False, *, format=None):
    import annotationlib
    if getattr(obj, '__no_type_check__', False):
        return {}
    if format is None:
        format = annotationlib.Format.VALUE
    result = {}
    bases = reversed(obj.__mro__) if isinstance(obj, type) else (obj,)
    for owner in bases:
        if owner is object:
            continue
        hints = annotationlib.get_annotations(owner, format=format)
        if format == annotationlib.Format.VALUE and any(isinstance(v, str) for v in hints.values()):
            hints = annotationlib.get_annotations(owner, globals=globalns, locals=localns, eval_str=True)
        for key, value in hints.items():
            if format != annotationlib.Format.STRING:
                if value is None:
                    value = type(None)
                if not include_extras:
                    while get_origin(value) in (Annotated, Required, NotRequired, ReadOnly):
                        value = get_args(value)[0]
            result[key] = value
    return result


def cast(typ, val):
    return val


def _unchanged(definition):
    return definition


overload = final = override = _unchanged


def runtime_checkable(cls):
    if Protocol not in cls.__bases__:
        raise TypeError("@runtime_checkable can be only applied to protocol classes")
    cls._is_runtime_protocol = True
    return cls


class _ProtocolMeta(type):
    def __instancecheck__(cls, obj):
        if Protocol not in cls.__bases__:
            return cls in type(obj).__mro__
        if not getattr(cls, "_is_runtime_protocol", False):
            raise TypeError("Instance and class checks can only be used with @runtime_checkable protocols")
        for name in _staged.annotations(cls):
            if not hasattr(obj, name):
                return False
        for name, value in cls.__dict__.items():
            if not name.startswith("_") and callable(value) and getattr(obj, name, None) is None:
                return False
        return True

class Protocol(metaclass=_ProtocolMeta):
    _is_runtime_protocol = False


class _SupportsMeta(_ProtocolMeta):
    def __instancecheck__(cls, obj):
        if Protocol not in cls.__bases__:
            return cls in type(obj).__mro__
        return _staged.supports_method(type(obj), cls._slot, obj)

    def __subclasscheck__(cls, other):
        if not isinstance(other, type):
            raise TypeError("issubclass() arg 1 must be a class")
        if Protocol not in cls.__bases__:
            return cls in other.__mro__
        return _staged.supports_method(other, cls._slot)


${["Int", "Float", "Complex", "Index", "Bytes", "Abs", "Round"]
  .map(
    (name) => `
@runtime_checkable
class Supports${name}(Protocol, metaclass=_SupportsMeta):
    __slots__ = ()
    _slot = "__${name.toLowerCase()}__"
    def __${name.toLowerCase()}__(self${name === "Round" ? ", ndigits=0" : ""}):
        pass
`,
  )
  .join("\n")}

def deprecated(message, *, category=None, stacklevel=1):
    return _unchanged


# Adapt typing's special forms to the staged annotation representation.
def _type_check(arg, msg):
    arg = _type_convert(arg)
    if arg in (ClassVar, Final, Generic, Protocol, Optional, Union, Literal, Annotated, Required, NotRequired, ReadOnly, Unpack, Concatenate):
        raise TypeError(f"Plain {arg} is not valid as type argument")
    if type(arg) is tuple:
        raise TypeError(f"{msg} Got {arg!r:.100}.")
    return arg


import sys
import collections
from types import GenericAlias as _GenericAlias
_sentinel = object()
${TYPED_NAMED_TUPLE}


def _typevar_prepare_subst(param, alias, args):
    index = alias.__parameters__.index(param)
    if index < len(args):
        return args
    if index == len(args) and param.has_default():
        return args + (param.__default__,)
    raise TypeError(f"Too few arguments for {alias}; actual {len(args)}, expected at least {index+1}")


class Generic:
    __slots__ = ()
    __class_getitem__ = classmethod(_generic_class_getitem)

    def __init_subclass__(cls, **kwargs):
        super().__init_subclass__(**kwargs)
        bases = cls.__dict__.get("__orig_bases__", cls.__bases__)
        if Generic in bases:
            raise TypeError("Cannot inherit from plain Generic")
        declared = [b.__parameters__ for b in bases if get_origin(b) is Generic]
        if len(declared) > 1:
            raise TypeError("Cannot inherit from Generic[...] multiple times.")
        params = _GenericAlias(cls, bases).__parameters__
        cls.__parameters__ = declared[0] if declared else params

`;
