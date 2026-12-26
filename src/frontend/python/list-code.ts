// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The methods of lists that are more than an instruction or two, written in Python without types (`generic.ts`). A name
 * with `_` in front is no method.
 */
export const LISTS = `
def extend(items, more) -> None:
    # A list first, since more can be items.
    for each in list(more):
        items.append(each)

def insert(items, place, value) -> None:
    last = len(items)
    place = max(0, place + last) if place < 0 else place
    items.append(value)
    while last > place:
        items[last] = items[last - 1]
        last -= 1
    items[last] = value

def index(items, value, start=0, stop=9007199254740991) -> int:
    place = max(0, start + len(items)) if start < 0 else start
    if stop < 0:
        stop += len(items)
    while place < stop and place < len(items):
        if items[place] == value:
            return place
        place += 1
    raise ValueError(repr(value) + " is not in list")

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
    if len(items) == 0:
        raise IndexError("pop from empty list")
    if place < 0:
        place += len(items)
    if place < 0 or place >= len(items):
        raise IndexError("pop index out of range")
    item = items[place]
    _drop(items, place, place + 1)
    return item

def _delete(items, place) -> None:
    if place < 0:
        place += len(items)
    if place < 0 or place >= len(items):
        raise IndexError("list assignment index out of range")
    _drop(items, place, place + 1)

def _delete_part(items, start, stop) -> None:
    size = len(items)
    first = max(0, start + size) if start < 0 else min(start, size)
    last = max(0, stop + size) if stop < 0 else min(stop, size)
    if first < last:
        _drop(items, first, last)
`;
