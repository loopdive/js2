// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `typing` and `typing_extensions`: annotation names and distinct type parameters. */
const ANNOTATIONS = `Any Callable ClassVar Concatenate Final Generic Iterable Iterator Literal Mapping NoReturn Optional
Self Sequence TypeAlias Union Annotated Dict List Set Tuple Type Never Required NotRequired`.split(/\s+/);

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
    return _staged.type_origin(tp)


def get_args(tp):
    return getattr(tp, "__args__", ())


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


def deprecated(message, *, category=None, stacklevel=1):
    return _unchanged
`;
