// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `deque`, written in Python without types (`generic.ts`). The parts of one (`_parts`): a list that is used as a ring, and
 * four numbers (`newDeque` in `deques.ts`): how many elements there are, the place of the first one in the ring, `maxlen` or
 * -1, and how often the deque has changed. The ring only grows when it is full, by the elements in front of the first
 * one, so that a value costs the same at both ends however many there are.
 */
export const DEQUES = `
def _slot(items, place):
    return place - len(items) if place >= len(items) else place

def _at(d, place):
    items, state = _parts(d)
    return items[_slot(items, state[1] + place)]

def _put(d, place, value):
    items, state = _parts(d)
    items[_slot(items, state[1] + place)] = value

def _unfold(items, state):
    # Behind the last place of a full ring there is room for what stands in front of the first element.
    for place in range(state[1]):
        items.append(items[place])

def append(d, value) -> None:
    items, state = _parts(d)
    state[3] += 1
    if state[0] == state[2]:
        if state[0] == 0:
            return
        _drop_first(items, state)
    if state[0] == len(items):
        if state[1] == 0:
            items.append(value)
            state[0] += 1
            return
        _unfold(items, state)
    items[_slot(items, state[1] + state[0])] = value
    state[0] += 1

def appendleft(d, value) -> None:
    items, state = _parts(d)
    state[3] += 1
    if state[0] == state[2]:
        if state[0] == 0:
            return
        state[0] -= 1
    if state[0] == len(items):
        if state[1] == 0:
            state[1] = len(items)
            items.append(value)
            state[0] += 1
            return
        _unfold(items, state)
    state[1] = state[1] - 1 if state[1] > 0 else len(items) - 1
    items[state[1]] = value
    state[0] += 1

def _drop_first(items, state):
    state[1] = _slot(items, state[1] + 1)
    state[0] -= 1

def pop(d):
    items, state = _parts(d)
    if state[0] == 0:
        raise IndexError("pop from an empty deque")
    state[3] += 1
    state[0] -= 1
    return items[_slot(items, state[1] + state[0])]

def popleft(d):
    items, state = _parts(d)
    if state[0] == 0:
        raise IndexError("pop from an empty deque")
    state[3] += 1
    value = items[state[1]]
    _drop_first(items, state)
    return value

def extend(d, values) -> None:
    if _is(d, values):
        for value in _listed(d):
            append(d, value)
        return
    for value in values:
        append(d, _fit(d, value))

def extendleft(d, values) -> None:
    if _is(d, values):
        for value in _listed(d):
            appendleft(d, value)
        return
    for value in values:
        appendleft(d, _fit(d, value))

def _listed(d):
    return [_at(d, place) for place in range(len(d))]

def _limit(d, most) -> None:
    if most is not None:
        if most < 0:
            raise ValueError("maxlen must be non-negative")
        _parts(d)[1][2] = most

def _maxlen(d) -> int | None:
    most = _parts(d)[1][2]
    return None if most < 0 else most

def copy(d):
    result = _empty_like(d)
    _parts(result)[1][2] = _parts(d)[1][2]
    extend(result, d)
    return result

def clear(d) -> None:
    items, state = _parts(d)
    if state[0] == 0:
        return
    while len(items) > 0:
        items.pop()
    state[0] = 0
    state[1] = 0
    state[3] += 1

def reverse(d) -> None:
    last = len(d) - 1
    for place in range(len(d) // 2):
        value = _at(d, place)
        _put(d, place, _at(d, last - place))
        _put(d, last - place, value)

def rotate(d, count=1) -> None:
    items, state = _parts(d)
    size = state[0]
    if size < 2:
        return
    state[3] += 1
    count %= size
    if size == len(items):
        state[1] = _slot(items, state[1] + size - count)
    elif count * 2 <= size:
        for _ in range(count):
            value = items[_slot(items, state[1] + size - 1)]
            state[1] = state[1] - 1 if state[1] > 0 else len(items) - 1
            items[state[1]] = value
    else:
        for _ in range(size - count):
            value = items[state[1]]
            state[1] = _slot(items, state[1] + 1)
            items[_slot(items, state[1] + size - 1)] = value

def _place(d, index):
    place = index + len(d) if index < 0 else index
    if not 0 <= place < len(d):
        raise IndexError("deque index out of range")
    return place

def _item(d, index):
    return _at(d, _place(d, index))

def _set_item(d, index, value) -> None:
    _put(d, _place(d, index), value)

def _delete_item(d, index) -> None:
    items, state = _parts(d)
    place = _place(d, index)
    state[3] += 1
    if place * 2 < state[0]:
        for each in range(place, 0, -1):
            _put(d, each, _at(d, each - 1))
        _drop_first(items, state)
    else:
        for each in range(place, state[0] - 1):
            _put(d, each, _at(d, each + 1))
        state[0] -= 1

def insert(d, index, value) -> None:
    size = len(d)
    if size == _parts(d)[1][2]:
        raise IndexError("deque already at its maximum size")
    place = max(0, index + size) if index < 0 else index
    if place >= size:
        append(d, value)
    elif place * 2 < size:
        appendleft(d, value)
        for each in range(place):
            _put(d, each, _at(d, each + 1))
        _put(d, place, value)
    else:
        append(d, value)
        for each in range(size, place, -1):
            _put(d, each, _at(d, each - 1))
        _put(d, place, value)

def _find(d, value, start, stop) -> int:
    changes = _parts(d)[1][3]
    for place in range(start, stop):
        if _at(d, place) == value:
            return place
        if _parts(d)[1][3] != changes:
            raise RuntimeError("deque mutated during iteration")
    raise ValueError(_named(value) + " is not in deque")

def index(d, value, start=0, stop=None) -> int:
    size = len(d)
    first = max(0, start + size) if start < 0 else start
    if stop is None:
        return _find(d, value, first, size)
    return _find(d, value, first, min(max(0, stop + size) if stop < 0 else stop, size))

def remove(d, value) -> None:
    changes = _parts(d)[1][3]
    for place in range(len(d)):
        is_found = _at(d, place) == value
        if _parts(d)[1][3] != changes:
            raise IndexError("deque mutated during iteration")
        if is_found:
            _delete_item(d, place)
            return
    raise ValueError(_named(value) + " is not in deque")

def count(d, value) -> int:
    found = 0
    for each in d:
        if each == value:
            found += 1
    return found

def _contains(d, value) -> bool:
    for each in d:
        if each == value:
            return True
    return False

def _equal(left, right) -> bool:
    if len(left) != len(right):
        return False
    for place in range(len(left)):
        if _at(left, place) != _at(right, place):
            return False
    return True

def _sum(left, right):
    result = copy(left)
    extend(result, right)
    return result

def _repeated(d, count):
    result = copy(d)
    _repeat(result, count)
    return result

def _repeat(d, count) -> None:
    state = _parts(d)[1]
    size = state[0]
    if size == 0:
        return
    if count <= 0:
        clear(d)
        return
    if state[2] >= 0:
        count = min(count, (state[2] + size - 1) // size)
    values = _listed(d)
    for _ in range(count - 1):
        for value in values:
            append(d, value)

def _iterate(d):
    return _each(d, len(d), _parts(d)[1][3])

def _each(d, left, changes):
    place = 0
    while True:
        if _parts(d)[1][3] != changes:
            raise RuntimeError("deque mutated during iteration")
        if left == 0:
            return
        yield _at(d, place)
        place += 1
        left -= 1

def _reverse(d):
    return _each_reversed(d, [len(d)], _parts(d)[1][3])

def _each_reversed(d, left, changes):
    # What is left is in a list, since a variable does not keep what it gets before an exception.
    while left[0] > 0:
        if _parts(d)[1][3] != changes:
            left[0] = 0
            raise RuntimeError("deque mutated during iteration")
        yield _at(d, left[0] - 1)
        left[0] -= 1

def _text(d) -> str:
    text = ""
    for value in d:
        text += (", " if text else "") + repr(value)
    most = _parts(d)[1][2]
    return "deque([" + text + ("])" if most < 0 else "], maxlen=" + str(most) + ")")
`;
