// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Python's built-in functions for iterators and what takes them, written in Python. They have no types, as the modules of
 * the library: a program gets a function for each combination of argument types (`generic.ts`). Names with an underscore
 * in front are for this file alone; those without code here are in `iteration.ts`.
 */
export const ITERABLES = `
def _iterate(sequence):
    place = 0
    while place < len(sequence):
        yield sequence[place]
        place += 1

def _range(start, stop, step):
    while start < stop if step > 0 else start > stop:
        yield start
        start += step

def reversed(sequence):
    return _reversed(sequence, len(sequence) - 1)

def _reversed(sequence, place):
    while 0 <= place < len(sequence):
        yield sequence[place]
        place -= 1

def enumerate(iterable, start=0):
    for each in iterable:
        yield start, each
        start += 1

def _zip1(first):
    for one in first:
        yield (one,)

def _zip2(first, second):
    others = iter(second)
    for one in first:
        if not _advance(others):
            return
        yield one, _current(others)

def _zip3(first, second, third):
    others = iter(third)
    for one, two in _zip2(first, second):
        if not _advance(others):
            return
        yield one, two, _current(others)

def _map1(function, iterable):
    for each in iterable:
        yield function(each)

def _map2(function, first, second):
    for one, two in _zip2(first, second):
        yield function(one, two)

def filter(function, iterable):
    for each in iterable:
        if function is None:
            if each:
                yield each
        elif function(each):
            yield each

def any(iterable):
    for each in iterable:
        if each:
            return True
    return False

def all(iterable):
    for each in iterable:
        if not each:
            return False
    return True

def sum(iterable, start=0):
    # Texts have no product with a number here, and Python does not add them either.
    total = start * 1
    if _gives_float(iterable):
        return _float_sum(iterable, float(total))
    for each in iterable:
        total += each
    return total

def _float_sum(iterable, total):
    # As CPython since 3.12: what each addition loses is added at the end.
    lost = 0.0
    for each in iterable:
        next_total = total + each
        lost += (total - next_total) + each if abs(total) >= abs(each) else (each - next_total) + total
        total = next_total
    return total + lost if lost != 0.0 and abs(lost) <= 1.7976931348623157e308 else total

def _least(iterable, key=None, default=None):
    items = iter(iterable)
    if not _advance(items):
        if default is None:
            raise ValueError("min() iterable argument is empty")
        return default
    best = _current(items)
    if key is None:
        for each in items:
            if each < best:
                best = each
        return best
    best_key = key(best)
    for each in items:
        each_key = key(each)
        if each_key < best_key:
            best = each
            best_key = each_key
    return best

def _greatest(iterable, key=None, default=None):
    items = iter(iterable)
    if not _advance(items):
        if default is None:
            raise ValueError("max() iterable argument is empty")
        return default
    best = _current(items)
    if key is None:
        for each in items:
            if each > best:
                best = each
        return best
    best_key = key(best)
    for each in items:
        each_key = key(each)
        if each_key > best_key:
            best = each
            best_key = each_key
    return best

def list(iterable):
    items = _empty(iterable)
    for each in iterable:
        items.append(each)
    return items

def sorted(iterable, *, key=None, reverse=False):
    items = list(iterable)
    _sort(items, key=key, reverse=reverse)
    return items

def _sort(items, *, key=None, reverse=False):
    if reverse:
        items.reverse()
    if key is None:
        _merge_sort(items, _is_less)
    else:
        pairs = list(_keyed(items, key))
        _merge_sort(pairs, _has_less_key)
        for place in range(len(items)):
            items[place] = pairs[place][1]
    if reverse:
        items.reverse()

def _keyed(iterable, key):
    for each in iterable:
        yield key(each), each

def _is_less(left, right):
    return left < right

def _has_less_key(left, right):
    return left[0] < right[0]

def _merge_sort(items, is_less):
    size = len(items)
    width = 8
    for start in range(0, size, width):
        for place in range(start + 1, min(start + width, size)):
            item = items[place]
            while place > start and is_less(item, items[place - 1]):
                items[place] = items[place - 1]
                place -= 1
            items[place] = item
    source = items
    target = items[:]
    while width < size:
        for start in range(0, size, 2 * width):
            middle = min(start + width, size)
            stop = min(middle + width, size)
            left = start
            right = middle
            for place in range(start, stop):
                if right >= stop or left < middle and not is_less(source[right], source[left]):
                    target[place] = source[left]
                    left += 1
                else:
                    target[place] = source[right]
                    right += 1
        source, target = target, source
        width *= 2
    if source is not items:
        for place in range(size):
            items[place] = source[place]
`;
