// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `heapq.merge`, written in Python without types. CPython's keeps lists of values, numbers and methods in its heap, which
 * have no type here; this one keeps places in lists and moves them in the same steps, so that the program's comparisons, keys
 * and generators run in the same order. Each source can have a type of its own, so only a constant says which one it is.
 */
export const HEAPS = `
def merge(*iterables, key=None, reverse=False):
    return _merge(_tuple(iter(iterables[index]) for index in range(len(iterables))), key, reverse)

def _merge(sources, key, reverse):
    values = _empty(sources[0])
    keys = values if key is None else [key(each) for each in values]
    # Which one of the sources gives each of the values.
    numbers: list[int] = []
    started = _tuple(_start(sources[index], index, numbers, values, keys, key) for index in range(len(sources)))
    heap = list(range(len(values)))
    for start in range(len(heap) // 2 - 1, -1, -1):
        _sift(heap, keys, start, reverse)
    while heap:
        first = heap[0]
        yield values[first]
        number = numbers[first]
        if True in _tuple(index == number and _next_into(sources[index], values, first) for index in range(len(sources))):
            if key is not None:
                # Nobody asks for the key of what comes after the end of all others.
                if len(heap) > 1:
                    keys[first] = key(values[first])
        else:
            last = heap.pop()
            if heap:
                heap[0] = last
        if heap:
            _sift(heap, keys, 0, reverse)

def _start(source, index, numbers, values, keys, key):
    has_value = _advance(source)
    if has_value:
        value = _current(source)
        if key is not None:
            keys.append(key(value))
        values.append(value)
        numbers.append(index)
    return has_value

def _next_into(source, values, place):
    has_value = _advance(source)
    if has_value:
        values[place] = _current(source)
    return has_value

def _sift(heap, keys, start, reverse):
    # As in CPython, down to the end and up again, which takes fewer comparisons.
    moved = heap[start]
    place = start
    child = 2 * place + 1
    while child < len(heap):
        if child + 1 < len(heap) and not _is_first(keys, heap[child], heap[child + 1], reverse):
            child += 1
        heap[place] = heap[child]
        place = child
        child = 2 * place + 1
    while place > start:
        parent = (place - 1) // 2
        if not _is_first(keys, moved, heap[parent], reverse):
            break
        heap[place] = heap[parent]
        place = parent
    heap[place] = moved

def _is_first(keys, one, other, reverse):
    if keys[one] == keys[other]:
        return one < other
    return keys[other] < keys[one] if reverse else keys[one] < keys[other]
`;
