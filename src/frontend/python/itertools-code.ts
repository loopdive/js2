// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Python's module `itertools`, written in Python without types (`generic.ts`): CPython's is in C. Each function asks for the
 * iterators of its arguments at once and is a generator from there on, so that nothing runs before the first value is
 * wanted. `Constant` is the type of an argument that is a constant where the compiler knows it, as a tuple then has one type
 * for each value;
 * `_tuple(… for index in range(…))` is a tuple with an element for each `index`, which is a constant in its code.
 */
export const ITERTOOLS = `
def count(start=0, step=1):
    while True:
        yield start
        start += step

def cycle(iterable, /):
    source = iter(iterable)
    return _cycle(source, _empty(source))

def _cycle(source, saved):
    for each in source:
        yield each
        saved.append(each)
    while len(saved) > 0:
        for each in saved:
            yield each

def repeat(object, times=...):
    if times is ...:
        return _repeat_always(object)
    return _repeat(object, _index(times))

def _index(x) -> int:
    if x is None:
        raise TypeError("'NoneType' object cannot be interpreted as an integer")
    return x

def _repeat_always(object):
    while True:
        yield object

def _repeat(object, times):
    while times > 0:
        yield object
        times -= 1

def accumulate(iterable, func=None, *, initial=None):
    if initial is None:
        return _accumulate(iter(iterable), func)
    return _accumulate_from(iter(iterable), func, initial)

def _accumulate(source, func):
    if _advance(source):
        total = _current(source)
        yield total
        for each in source:
            total = total + each if func is None else func(total, each)
            yield total

def _accumulate_from(source, func, total):
    yield total
    for each in source:
        total = total + each if func is None else func(total, each)
        yield total

def chain(*iterables):
    if iterables is None:
        _unsupported("chain() without a value")
    if len(iterables) == 1:
        return iter(iterables[0])
    others = _tuple(iterables[index] for index in range(1, len(iterables)))
    return _chain(iter(iterables[0]), chain(*others))

def _chain(first, second):
    for each in first:
        yield each
    for each in second:
        yield each

def _chain_from_iterable(iterable):
    return _flat(iter(iterable))

def _flat(source):
    for inner in source:
        for each in inner:
            yield each

def compress(data, selectors):
    return _compress(iter(data), iter(selectors))

def _compress(data, selectors):
    for each, is_wanted in zip(data, selectors):
        if is_wanted:
            yield each

def dropwhile(predicate, iterable, /):
    return _dropwhile(predicate, iter(iterable))

def _dropwhile(predicate, source):
    has_begun = False
    for each in source:
        if not has_begun:
            has_begun = not predicate(each)
        if has_begun:
            yield each

def takewhile(predicate, iterable, /):
    return _takewhile(predicate, iter(iterable))

def _takewhile(predicate, source):
    for each in source:
        if not predicate(each):
            break
        yield each

def filterfalse(function, iterable, /):
    return _filterfalse(function, iter(iterable))

def _filterfalse(function, source):
    for each in source:
        if function is None:
            if not each:
                yield each
        elif not function(each):
            yield each

def starmap(function, iterable, /):
    return _starmap(function, iter(iterable))

def _starmap(function, source):
    for each in source:
        yield function(*each)

def pairwise(iterable, /):
    return _pairwise(iter(iterable))

def _pairwise(source):
    if _advance(source):
        before = _current(source)
        for each in source:
            yield before, each
            before = each

def islice(iterable, start, stop=..., step=None, /):
    if stop is ...:
        if start is not None and start < 0:
            raise ValueError("Stop argument for islice() must be None or an integer: 0 <= x <= sys.maxsize.")
        return _islice(iter(iterable), 0, -1 if start is None else start, 1)
    first = 0 if start is None else start
    last = -1 if stop is None else stop
    if stop is not None and last < 0:
        raise ValueError("Stop argument for islice() must be None or an integer: 0 <= x <= sys.maxsize.")
    if first < 0:
        raise ValueError("Indices for islice() must be None or an integer: 0 <= x <= sys.maxsize.")
    width = 1 if step is None else step
    if width < 1:
        raise ValueError("Step for islice() must be a positive integer or None.")
    return _islice(iter(iterable), first, last, width)

def _islice(source, start, stop, step):
    # stop is -1 if there is none.
    place = 0
    wanted = start
    while True:
        while place < wanted and _advance(source):
            place += 1
        if place < wanted or 0 <= stop <= place or not _advance(source):
            break
        place += 1
        wanted = wanted + step if stop < 0 else min(wanted + step, stop)
        yield _current(source)

def tee(iterable, n: Constant = 2, /):
    if n < 0:
        raise ValueError("n must be >= 0")
    source = iter(iterable)
    saved = _empty(source)
    return _tuple(_tee(source, saved) for _ in range(n))

def _tee(source, saved):
    place = 0
    while place < len(saved) or _advance(source):
        if place == len(saved):
            saved.append(_current(source))
        yield saved[place]
        place += 1

def groupby(iterable, key=None):
    return _groupby(iter(iterable), key)

def _groupby(source, key):
    if _advance(source):
        first = _current(source)
        # What the groups share: the last value, its key, the number of the group that can go on, whether nobody has taken
        # the last value, and whether it is the first one of its group, whose key can be a NaN.
        values = [first]
        keys = [first if key is None else key(first)]
        state = [0, 1, 1]
        while True:
            wanted = keys[0]
            state[2] = 1
            yield wanted, _group(source, key, values, keys, state, state[0], wanted)
            state[0] += 1
            while state[2] > 0 or wanted == keys[0]:
                if not _has_next(source, key, values, keys, state):
                    return

def _group(source, key, values, keys, state, number, wanted):
    while state[0] == number:
        if state[1] == 0 and not _has_next(source, key, values, keys, state):
            break
        if state[2] == 0 and not wanted == keys[0]:
            break
        state[1] = 0
        yield values[0]

def _has_next(source, key, values, keys, state) -> bool:
    if not _advance(source):
        return False
    value = _current(source)
    keys[0] = value if key is None else key(value)
    values[0] = value
    state[1] = 1
    state[2] = 0
    return True

def combinations(iterable, r: Constant):
    pool = list(iterable)
    if r < 0:
        raise ValueError("r must be non-negative")
    return _combinations(pool, r)

def _combinations(pool, r: Constant):
    size = len(pool)
    if r <= size:
        places = list(range(r))
        while True:
            yield _tuple(pool[places[index]] for index in range(r))
            last = r - 1
            while last >= 0 and places[last] == last + size - r:
                last -= 1
            if last < 0:
                break
            places[last] += 1
            for place in range(last + 1, r):
                places[place] = places[place - 1] + 1

def combinations_with_replacement(iterable, r: Constant):
    pool = list(iterable)
    if r < 0:
        raise ValueError("r must be non-negative")
    return _combinations_with_replacement(pool, r)

def _combinations_with_replacement(pool, r: Constant):
    size = len(pool)
    if size > 0 or r == 0:
        places = [0 for _ in range(r)]
        while True:
            yield _tuple(pool[places[index]] for index in range(r))
            last = r - 1
            while last >= 0 and places[last] == size - 1:
                last -= 1
            if last < 0:
                break
            next_place = places[last] + 1
            for place in range(last, r):
                places[place] = next_place

def permutations(iterable, r: Constant = None):
    pool = list(iterable)
    if r is None:
        return _permutations(pool, len(pool))
    if r < 0:
        raise ValueError("r must be non-negative")
    return _permutations(pool, r)

def _permutations(pool, r: Constant):
    size = len(pool)
    if r <= size:
        places = list(range(size))
        cycles = list(range(size, size - r, -1))
        while True:
            yield _tuple(pool[places[index]] for index in range(r))
            last = r - 1
            while last >= 0:
                cycles[last] -= 1
                if cycles[last] > 0:
                    break
                places.append(places.pop(last))
                cycles[last] = size - last
                last -= 1
            if last < 0:
                break
            other = size - cycles[last]
            places[last], places[other] = places[other], places[last]

def batched(iterable, n, *, strict=False):
    if n < 1:
        raise ValueError("n must be at least one")
    return _batched(iter(iterable), n, strict)

def _batched(source, n, strict):
    while _advance(source):
        batch = [_current(source)]
        while len(batch) < n and _advance(source):
            batch.append(_current(source))
        if strict and len(batch) != n:
            raise ValueError("batched(): incomplete batch")
        yield tuple(batch)

def product(*iterables, repeat: Constant = 1):
    if repeat < 0:
        raise ValueError("repeat argument cannot be negative")
    lists = _tuple((list(iterables[index]) if repeat != 0 else _empty(iterables[index])) for index in range(len(iterables)))
    return _product(_tuple(lists[index] for _ in range(repeat) for index in range(len(lists))))

def _product(pools):
    sizes = list(_tuple(len(pools[index]) for index in range(len(pools))))
    if 0 not in sizes:
        places = [0 for _ in sizes]
        while True:
            yield _tuple(pools[index][places[index]] for index in range(len(pools)))
            last = len(sizes) - 1
            while last >= 0 and places[last] == sizes[last] - 1:
                places[last] = 0
                last -= 1
            if last < 0:
                break
            places[last] += 1

def zip_longest(*iterables, fillvalue=None):
    return _longest(_tuple(iter(iterables[index]) for index in range(len(iterables))), fillvalue)

def _longest(sources, fillvalue):
    has_more = [True for _ in range(len(sources))]
    while True:
        found = _tuple(_next_or(sources[index], fillvalue, has_more, index) for index in range(len(sources)))
        if True not in has_more:
            break
        yield found

def _next_or(source, fillvalue, has_more, index):
    has_more[index] = has_more[index] and _advance(source)
    return _current(source) if has_more[index] else fillvalue
`;
