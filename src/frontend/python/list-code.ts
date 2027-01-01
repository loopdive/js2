// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The methods of lists that are more than an instruction or two, written in Python without types (`generic.ts`). A name
 * with `_` in front is no method.
 */
export const LISTS = `
def extend(items, more) -> None:
    if isinstance(more, list):
        # The elements that it has now, since it can be items.
        for place in range(len(more)):
            items.append(more[place])
    else:
        for each in more:
            items.append(each)

def _check_position(place) -> None:
    if place < -2147483648 or place > 2147483647:
        raise OverflowError("Python int too large to convert to C ssize_t")

def insert(items, place, value) -> None:
    _check_position(place)
    last = len(items)
    place = _bound(place, last)
    items.append(value)
    while last > place:
        items[last] = items[last - 1]
        last -= 1
    items[last] = value

def index(items, value, start=0, stop=9007199254740991) -> int:
    place = _place_of(items, value, start, stop)
    if place < 0:
        raise ValueError("list.index(x): x not in list")
    return place

def _index_in_tuple(items, value, start=0, stop=9007199254740991) -> int:
    place = _place_of(items, value, start, stop)
    if place < 0:
        raise ValueError("tuple.index(x): x not in tuple")
    return place

def _place_of(items, value, start, stop) -> int:
    place = _bound(start, len(items))
    end = _bound(stop, len(items))
    # The comparison can run code that changes the list.
    while place < end and place < len(items):
        if items[place] == value:
            return place
        place += 1
    return -1

def count(items, value) -> int:
    number = 0
    for each in items:
        if each == value:
            number += 1
    return number

def remove(items, value) -> None:
    for place in range(len(items)):
        if items[place] == value:
            _drop(items, place, place + 1)
            return
    raise ValueError("list.remove(x): x not in list")

def clear(items) -> None:
    _drop(items, 0, len(items))

def copy(items):
    return items[:]

def _text_as_tuple(items) -> str:
    text = str(items)
    return "(" + text[1:-1] + (",)" if len(items) == 1 else ")")

def _stepped(items, start, stop, step):
    if step == 0:
        raise ValueError("slice step cannot be zero")
    length = len(items)
    first = _step_bound((0 if step > 0 else length) if start is None else start, length, step)
    last = (length if step > 0 else -1) if stop is None else _step_bound(stop, length, step)
    part = items[:0]
    for place in range(first, last, step):
        if isinstance(items, str):
            part += items[place]
        else:
            part.append(items[place])
    return part

def _step_bound(place, length, step) -> int:
    # Behind the last place, or in front of the first one for a step back, there is one more bound.
    if place < 0:
        return max(place + length, -1 if step < 0 else 0)
    return min(place, length - 1 if step < 0 else length)

def reverse(items) -> None:
    last = len(items) - 1
    for place in range(len(items) // 2):
        items[place], items[last - place] = items[last - place], items[place]

def _drop(items, start, stop) -> None:
    for place in range(stop, len(items)):
        items[start + place - stop] = items[place]
    for _ in range(stop - start):
        items.pop()

def _pop(items, place):
    _check_position(place)
    if len(items) == 0:
        raise IndexError("pop from empty list")
    place = _within(items, place, "pop index out of range")
    item = items[place]
    _drop(items, place, place + 1)
    return item

def _within(items, place, failure) -> int:
    if place < 0:
        place += len(items)
    if place < 0 or place >= len(items):
        raise IndexError(failure)
    return place

def _delete(items, place) -> None:
    place = _within(items, place, "list assignment index out of range")
    _drop(items, place, place + 1)

def _delete_part(items, start, stop) -> None:
    first = _bound(start, len(items))
    last = _bound(stop, len(items))
    if first < last:
        _drop(items, first, last)
`;
