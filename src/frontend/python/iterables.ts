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

def _reversed_range(start, stop, step):
    count = (stop - start + step - (1 if step > 0 else -1)) // step
    return _range(start + (count - 1) * step, start - step, -step) if count > 0 else _range(0, 0, 1)

def _reverse(sequence):
    return _reversed(sequence, len(sequence) - 1)

def _reversed(sequence, place):
    while 0 <= place < len(sequence):
        yield sequence[place]
        place -= 1

def enumerate(iterable, start=0):
    for each in iterable:
        yield start, each
        start += 1

# As in Python, the ends of zip and map are for now: whoever asks again gets what there is by then.
def _zip1(first):
    for one in first:
        yield (one,)

def _zip2(first, second):
    while True:
        if not _advance(first):
            raise StopIteration
        one = _current(first)
        if not _advance(second):
            raise StopIteration
        yield one, _current(second)

def _zip3(first, second, third):
    while True:
        if not _advance(first):
            raise StopIteration
        one = _current(first)
        if not _advance(second):
            raise StopIteration
        two = _current(second)
        if not _advance(third):
            raise StopIteration
        yield one, two, _current(third)

def _map1(function, iterable):
    for each in iterable:
        yield function(each)

def _map2(function, first, second):
    while True:
        if not _advance(first):
            raise StopIteration
        one = _current(first)
        if not _advance(second):
            raise StopIteration
        yield function(one, _current(second))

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

def _sum_in_parts(iterable, start=0):
    # An integer sum of any length as high * 2**32 + low, and any other sum as it is.
    if _gives_int(iterable):
        if isinstance(start, int):
            high = 0
            low = start * 1
            for each in iterable:
                if abs(low) >= 1125899906842624 or abs(each) >= 1125899906842624:
                    high += low // 4294967296 + each // 4294967296
                    low = low % 4294967296 + each % 4294967296
                else:
                    low += each
            return high, low
    return sum(iterable, start)

def _float_sum(iterable, total):
    # As CPython since 3.12: what each addition loses is added at the end.
    lost = 0.0
    for each in iterable:
        next_total = total + each
        lost += (total - next_total) + each if abs(total) >= abs(each) else (each - next_total) + total
        total = next_total
    return total + lost if lost != 0.0 and not _is_infinite(abs(lost)) else total

def _least(iterable, key=None, default=...):
    return _best(iterable, _is_less, "min() iterable argument is empty", key, default)

def _greatest(iterable, key=None, default=...):
    return _best(iterable, _is_greater, "max() iterable argument is empty", key, default)

def _best(iterable, is_better, message, key, default):
    items = iter(iterable)
    if not _advance(items):
        if default is ...:
            raise ValueError(message)
        return default
    best = _current(items)
    if key is None:
        for each in items:
            if is_better(each, best):
                best = each
        return best
    best_key = key(best)
    for each in items:
        each_key = key(each)
        if is_better(each_key, best_key):
            best = each
            best_key = each_key
    return best

def _is_before(left, right, or_same) -> bool:
    for place in range(min(len(left), len(right))):
        if left[place] != right[place]:
            return left[place] < right[place]
    return len(left) < len(right) or or_same and len(left) == len(right)

def _have_same(left, right) -> bool:
    if len(left) != len(right):
        return False
    for place in range(len(left)):
        if left[place] != right[place]:
            return False
    return True

def list(iterable):
    items = _empty(iterable)
    for each in iterable:
        items.append(each)
    return items

def sorted(iterable, *, key=None, reverse=False):
    items = list(iterable)
    _arrange(items, key, reverse)
    return items

def _sort(items, *, key=None, reverse=False):
    if key is None and not _have_code(items):
        _arrange(items, key, reverse)
    else:
        _sort_apart(items, key, reverse)

def _sorted_compared(iterable, *, compare, reverse=False):
    items = list(iterable)
    _sort_by(items, None, reverse, compare)
    return items

def _sort_compared(items, *, compare, reverse=False):
    _sort_apart(items, None, reverse, compare)

def _sort_apart(items, key, reverse, compare=None):
    # As in CPython, the code of the program that runs meanwhile finds an empty list. After an exception it is as before.
    result = items[:]
    apart = items[:] if key is None else result
    _clear(items)
    try:
        if compare is None:
            _arrange(apart, key, reverse)
        else:
            _sort_by(apart, None, reverse, compare)
        result = apart
    finally:
        was_changed = len(items) > 0
        _clear(items)
        for each in result:
            items.append(each)
    if was_changed:
        raise ValueError("list modified during sort")

def _clear(items):
    while len(items) > 0:
        items.pop()

def _arrange(items, key, reverse):
    if key is None:
        _sort_by(items, _is_less, reverse)
        return
    pairs = list(_keyed(items, key))
    _sort_by(pairs, _has_less_key, reverse)
    for place in range(len(items)):
        items[place] = pairs[place][1]

def _sort_by(items, is_less, reverse, compare=None):
    if reverse:
        items.reverse()
    _merge_sort(items, is_less, compare)
    if reverse:
        items.reverse()

def _keyed(iterable, key):
    for each in iterable:
        yield key(each), each

def _is_less(left, right):
    return left < right

def _is_greater(left, right):
    return left > right

def _has_less_key(left, right):
    return left[0] < right[0]

def _goes_first(left, right, is_less, compare):
    return is_less(left, right) if compare is None else compare(left, right) < 0

# With compare, the function of cmp_to_key, there is no is_less.
def _merge_sort(items, is_less, compare):
    size = len(items)
    width = 8
    for start in range(0, size, width):
        for last in range(start + 1, min(start + width, size)):
            item = items[last]
            place = last
            while place > start and _goes_first(item, items[place - 1], is_less, compare):
                place -= 1
            for other in range(last, place, -1):
                items[other] = items[other - 1]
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
                if right >= stop or left < middle and not _goes_first(source[right], source[left], is_less, compare):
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
