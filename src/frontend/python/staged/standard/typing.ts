// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `typing` and `typing_extensions`: names for annotations, which the evaluation does not look at. */
const ANNOTATIONS = `Any Callable ClassVar Concatenate Final Generic Iterable Iterator Literal Mapping NoReturn Optional
Self Sequence TypeAlias Union Annotated Dict List Set Tuple Type Never Required NotRequired`.split(/\s+/);

export const TYPING = `
import _staged

TYPE_CHECKING = False
${ANNOTATIONS.map((name) => `${name} = _staged.annotation("${name}")`).join("\n")}


def TypeVar(name, *constraints, bound=None, default=None, covariant=False, contravariant=False):
    return _staged.annotation(name)


def ParamSpec(name):
    return _staged.annotation(name)


def cast(typ, val):
    return val


def _unchanged(definition):
    return definition


overload = final = override = runtime_checkable = _unchanged


class Protocol:
    pass


def deprecated(message, *, category=None, stacklevel=1):
    return _unchanged
`;
