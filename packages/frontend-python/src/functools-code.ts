// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `functools`. Only `reduce` does here what it does in Python: the frontend itself knows what the others stand for
 * (`cached-functions.ts`, `partials.ts`, `iteration.ts`).
 */
export const FUNCTOOLS = `
def cache(user_function, /):
    pass

def lru_cache(maxsize=128, typed=False):
    pass

def cmp_to_key(mycmp):
    pass

def partial(func, /, *args):
    pass

def reduce(function, iterable, initial=..., /):
    items = iter(iterable)
    if initial is ...:
        if not _advance(items):
            raise TypeError("reduce() of empty iterable with no initial value")
        value = _current(items)
    else:
        value = initial
    for each in items:
        value = function(value, each)
    return value
`;

/**
 * What a function with `@lru_cache` does, on top of the code of dictionaries (`dictionary-code.ts`). The results stand
 * in the order in which they were last used. `counts`: the hits and the misses; `limit`: below 0 there is none.
 */
export const CACHES = `
def cached_call(d, counts, key, limit, run):
    place = _find(d, key, _hash(key))
    if place >= 0:
        counts[0] += 1
        value = _parts(d)[1][place]
        if limit > 0 and place + 1 < len(_parts(d)[0]):
            _remove(d, place)
            _set(d, key, value)
        return value
    counts[1] += 1
    value = run()
    # The function can have called itself with the same arguments.
    if limit < 0 or limit > 0 and not _contains(d, key):
        if 0 < limit <= len(d):
            _remove(d, _oldest(d))
        _set(d, key, value)
    return value

def cached_count(d):
    return len(d)

def cached_clear(d, counts):
    clear(d)
    counts[0] = 0
    counts[1] = 0

def _oldest(d):
    keys, values, hashes, table, state = _parts(d)
    place = state[2]
    while hashes[place] == ${2 ** 40}:
        place += 1
    state[2] = place
    return place
`;
