// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `collections` */
export const COLLECTIONS = `
import _staged
from _staged import OrderedDict


def namedtuple(typename, field_names):
    fields = tuple(field_names.replace(",", " ").split() if isinstance(field_names, str) else field_names)

    class Made:
        _fields = fields

        def __init__(self, *values, **keywords):
            assert len(values) <= len(fields), "too many values for the namedtuple"
            assert all(name in fields[len(values):] for name in keywords), "a wrong or repeated field of the namedtuple"
            for name in fields[len(values):]:
                assert name in keywords, "a field of the namedtuple has no value"
            for name, value in [*zip(fields, values), *keywords.items()]:
                setattr(self, name, value)

        def _values(self):
            return tuple([getattr(self, name) for name in fields])

        def __iter__(self):
            return iter(self._values())

        def __len__(self):
            return len(fields)

        def __getitem__(self, index):
            return self._values()[index]

        def __eq__(self, other):
            return self._values() == (other._values() if isinstance(other, Made) else other)

        def __repr__(self):
            return type(self).__name__ + "(" + ", ".join([f"{name}={getattr(self, name)!r}" for name in fields]) + ")"

    return _staged.renamed(Made, typename)
`;

/** `collections.abc`: only questions, nothing to extend. */
export const COLLECTIONS_ABC = `
import _staged


class _Question(type):
    def __instancecheck__(self, value):
        return self._holds(value)


class Iterable(metaclass=_Question):
    @staticmethod
    def _holds(value):
        return _staged.iterable(value)


class Iterator(metaclass=_Question):
    @staticmethod
    def _holds(value):
        return _staged.iterates(value)


class Callable(metaclass=_Question):
    @staticmethod
    def _holds(value):
        return callable(value)


class Mapping(metaclass=_Question):
    @staticmethod
    def _holds(value):
        return isinstance(value, dict)


class Sequence(metaclass=_Question):
    @staticmethod
    def _holds(value):
        return isinstance(value, (list, tuple, str, range))
`;
