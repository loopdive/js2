// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  MAPPING_POP,
  CHECK_METHODS,
  USER_DICT,
  USER_LIST,
  MAPPING_EQUAL,
  MAPPING_GET,
  MUTABLE_MAPPING_METHODS,
} from "../../../../stdlib/generated/python-collections.js";
import { ASYNC_ABC } from "../../../../stdlib/generated/python-async-abc.js";
import { DEQUE } from "./deque.js";
import { NAMED_TUPLE, COUNTER, CHAIN_MAP, USER_STRING } from "../../../../stdlib/generated/python-containers.js";
/** The public ABCs can import abc and types after the private protocols bootstrap. */
export const PUBLIC_ABC = `
from _collections_abc import Iterable, Iterator, Callable, Mapping, MutableMapping, Sequence, MutableSequence, _check_methods
from abc import ABCMeta, abstractmethod
from types import GenericAlias, CoroutineType as coroutine, AsyncGeneratorType as async_generator

${ASYNC_ABC}
`;

/** `collections` */
export const COLLECTIONS = `
import _staged
from _staged import OrderedDict, defaultdict
import _collections_abc

${USER_DICT}
${USER_LIST}


import sys as _sys
from keyword import iskeyword as _iskeyword
from operator import itemgetter as _itemgetter
from reprlib import recursive_repr as _recursive_repr
from itertools import chain as _chain, repeat as _repeat, starmap as _starmap

def _tuplegetter(index, doc):
    return property(_itemgetter(index), None, None, doc)

${NAMED_TUPLE}
${COUNTER}
${CHAIN_MAP}
${DEQUE}
${USER_STRING}
`;

/** Collection protocols used by isinstance, inherited methods and pattern matching. */
export const COLLECTIONS_ABC = `
import _staged

${CHECK_METHODS}


class _Question(type):
    def __getitem__(self, arg):
        from types import GenericAlias
        return GenericAlias(self, arg)

    def __instancecheck__(self, value):
        if self in type(value).__mro__ or ('_holds' in self.__dict__ and self._holds(value)):
            return True
        for base in type(value).__mro__:
            if base in self.__dict__.get("_registered", ()):
                return True
        return False

    def register(self, cls):
        if "_registered" not in self.__dict__:
            self._registered = []
        if cls not in self._registered:
            self._registered.append(cls)
        return cls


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

    def items(self):
        return [(key, self[key]) for key in self]

    def keys(self):
        return [key for key in self]

    def values(self):
        return [self[key] for key in self]

${MAPPING_GET}
${MAPPING_EQUAL}

class MutableMapping(Mapping):
${MAPPING_POP}
    @staticmethod
    def _holds(value):
        return isinstance(value, dict)
${MUTABLE_MAPPING_METHODS}


class Sequence(metaclass=_Question):
    @staticmethod
    def _holds(value):
        return isinstance(value, (list, tuple, str, range, bytes, bytearray, memoryview))


class MutableSequence(Sequence):
    @staticmethod
    def _holds(value):
        return isinstance(value, (list, bytearray))
`;
