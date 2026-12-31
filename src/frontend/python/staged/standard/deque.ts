// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The double-ended queue of Modules/_collectionsmodule.c. Contiguous integer
 * keys keep both ends and indexing constant time without host object pointers. */
export const DEQUE = `
def _as_index(value):
    if isinstance(value, int):
        return int(value)
    method = getattr(type(value), "__index__", None)
    if method is None:
        raise TypeError(f"'{type(value).__name__}' object cannot be interpreted as an integer")
    result = method(value)
    if not isinstance(result, int):
        raise TypeError("__index__ returned non-int")
    return result


class _deque_iterator:
    __slots__ = ("queue", "state", "pos", "left", "step")

    def __init__(self, queue, reverse=False):
        self.queue = queue
        self.state = queue._state
        self.left = len(queue)
        self.pos = self.left - 1 if reverse else 0
        self.step = -1 if reverse else 1

    def __iter__(self):
        return self

    def __length_hint__(self):
        return self.left

    def __next__(self):
        if self.state != self.queue._state:
            self.left = 0
            raise RuntimeError("deque mutated during iteration")
        if not self.left:
            raise StopIteration
        value = self.queue[self.pos]
        self.left -= 1
        self.pos += self.step
        return value


class deque:
    __slots__ = ("_data", "_start", "_limit", "_state", "__weakref__")
    __hash__ = None

    def __init__(self, iterable=(), maxlen=None):
        if maxlen is not None:
            maxlen = _as_index(maxlen)
            if maxlen < 0:
                raise ValueError("maxlen must be non-negative")
        self._data = {}
        self._limit = maxlen
        self._start = 0
        self._state = getattr(self, "_state", 0) + 1
        self.extend(iterable)

    @property
    def maxlen(self):
        return self._limit

    def __len__(self):
        return len(self._data)

    def __iter__(self):
        return _deque_iterator(self)

    def __reversed__(self):
        return _deque_iterator(self, True)

    def _key(self, i):
        i = _as_index(i)
        if i < 0:
            i += len(self)
        if i < 0 or i >= len(self):
            raise IndexError("deque index out of range")
        return self._start + i

    def __getitem__(self, i):
        return self._data[self._key(i)]

    def __setitem__(self, i, value):
        self._data[self._key(i)] = value

    def __delitem__(self, i):
        offset = self._key(i) - self._start
        self.rotate(-offset)
        self.popleft()
        self.rotate(offset)

    def clear(self):
        if self._data:
            self._state += 1
            self._start = 0
            self._data.clear()

    def append(self, value, /):
        self._data[self._start + len(self)] = value
        if self._limit is not None and len(self) > self._limit:
            self.popleft()
        else:
            self._state += 1

    def appendleft(self, value, /):
        self._start -= 1
        self._data[self._start] = value
        if self._limit is not None and len(self) > self._limit:
            self.pop()
        else:
            self._state += 1

    def pop(self):
        if not self._data:
            raise IndexError("pop from an empty deque")
        self._state += 1
        return self._data.pop(self._start + len(self) - 1)

    def popleft(self):
        if not self._data:
            raise IndexError("pop from an empty deque")
        self._state += 1
        self._start += 1
        return self._data.pop(self._start - 1)

    def extend(self, iterable, /):
        for value in (list(self) if iterable is self else iterable):
            self.append(value)

    def extendleft(self, iterable, /):
        for value in (list(self) if iterable is self else iterable):
            self.appendleft(value)

    def rotate(self, n=1, /):
        n = _as_index(n)
        size = len(self)
        if size < 2:
            return
        self._state += 1
        n %= size
        if n <= size // 2:
            for i in range(n):
                self.appendleft(self.pop())
        else:
            for i in range(size - n):
                self.append(self.popleft())

    def reverse(self):
        for i in range(len(self) // 2):
            self[i], self[-i-1] = self[-i-1], self[i]

    def insert(self, i, value, /):
        i = _as_index(i)
        if len(self) == self._limit:
            raise IndexError("deque already at its maximum size")
        pos = max(0, i + len(self)) if i < 0 else min(i, len(self))
        self.rotate(-pos)
        self.appendleft(value)
        self.rotate(pos)

    def _find(self, value, start, stop, count):
        state = self._state
        hits = 0
        for i in range(start, stop):
            item = self[i]
            if item is value or item == value:
                if not count:
                    return i
                hits += 1
            if state != self._state:
                raise RuntimeError("deque mutated during iteration")
        return hits if count else -1

    def count(self, value, /):
        return self._find(value, 0, len(self), True)

    def __contains__(self, value):
        return self._find(value, 0, len(self), False) >= 0

    def index(self, value, start=0, stop=_sys.maxsize, /):
        start, stop = _as_index(start), _as_index(stop)
        n = len(self)
        start = max(start+n, 0) if start < 0 else start
        stop = stop+n if stop < 0 else min(n, stop)
        index = self._find(value, start, stop, False)
        if index < 0:
            raise ValueError(f"{value!r} is not in deque")
        return index

    def remove(self, value, /):
        state = self._state
        for i in range(len(self)):
            entry = self[i]
            found = entry is value or entry == value
            if state != self._state:
                raise IndexError("deque mutated during iteration")
            if found:
                del self[i]
                return
        raise ValueError("deque.remove(x): x not in deque")

    def copy(self):
        return type(self)(self) if self._limit is None else type(self)(self, self._limit)

    __copy__ = copy

    def __add__(self, other):
        if not isinstance(other, deque):
            raise TypeError("can only concatenate deque to deque")
        result = self.copy()
        result.extend(other)
        return result

    def __iadd__(self, other):
        self.extend(other)
        return self

    def __imul__(self, n):
        n = _as_index(n)
        if n <= 0:
            self.clear()
        if self and n > 1:
            block = list(self)
            if self._limit is not None:
                n = min(n, 1 + (self._limit + len(block) - 1) // len(block))
            for i in range(n - 1):
                self.extend(block)
        return self

    def __mul__(self, n):
        result = self.copy()
        result *= n
        return result

    __rmul__ = __mul__

    @_recursive_repr("[...]")
    def __repr__(self):
        limit = "" if self._limit is None else f", maxlen={self._limit}"
        return f"{type(self).__name__}({list(self)!r}{limit})"

    @classmethod
    def __class_getitem__(cls, item):
        from types import GenericAlias
        return GenericAlias(cls, item)

${["eq", "ne", "lt", "le", "gt", "ge"]
  .map(
    (method, i) => `    def __${method}__(self, other):
        if not isinstance(other, deque):
            return NotImplemented
        return list(self) ${["==", "!=", "<", "<=", ">", ">="][i]} list(other)
`,
  )
  .join("\n")}
_collections_abc.MutableSequence.register(deque)
`;
