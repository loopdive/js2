// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Beyond every hash, which has 32 bits. */
const GONE = 2 ** 40;
/** That of CPython since 3.12, where it shows in the order of a set. */
export const HASH_OF_NONE = 0xfca86420;

/**
 * Dictionaries, written in Python without types (`generic.ts`). The parts of one (`_parts`): the keys and the values in the
 * order in which they came, the hash of each key, a table of places in these lists plus 1, open addressed, and three
 * numbers: how many entries there are, behind which place none is left, and before which one none is. An entry that is gone has the hash `GONE`.
 */
export const DICTIONARIES = `
def _find(d, key, hash):
    keys, values, hashes, table, state = _parts(d)
    size = len(table)
    if size == 0:
        return -1
    slot = _slot(hash, size)
    while table[slot] != 0:
        place = table[slot] - 1
        if hashes[place] == hash and keys[place] == key:
            return place
        slot = slot + 1 if slot + 1 < size else 0
    return -1

def _note(table, hash, place):
    size = len(table)
    slot = _slot(hash, size)
    while table[slot] != 0:
        slot = slot + 1 if slot + 1 < size else 0
    table[slot] = place + 1

def _tidy(d):
    keys, values, hashes, table, state = _parts(d)
    live = 0
    for place in range(len(keys)):
        if hashes[place] != ${GONE}:
            if live != place:
                keys[live] = keys[place]
                values[live] = values[place]
                hashes[live] = hashes[place]
            live += 1
    while len(keys) > live:
        keys.pop()
        values.pop()
        hashes.pop()
    for slot in range(len(table)):
        table[slot] = 0
    size = max(8, len(table))
    while size < (live + 1) * 2:
        size *= 2
    while len(table) < size:
        table.append(0)
    for place in range(live):
        _note(table, hashes[place], place)
    state[2] = 0

def _set(d, key, value):
    hash = _hash(key)
    place = _find(d, key, hash)
    keys, values, hashes, table, state = _parts(d)
    if place >= 0:
        values[place] = value
        return
    if (len(keys) + 1) * 3 > len(table) * 2:
        _tidy(d)
    _note(table, hash, len(keys))
    keys.append(key)
    values.append(value)
    hashes.append(hash)
    state[0] += 1
    state[1] = len(keys)

def _get(d, key):
    place = _find(d, key, _hash(key))
    if place < 0:
        raise KeyError(key)
    return _parts(d)[1][place]

def _get_or_make(d, key):
    place = _find(d, key, _hash(key))
    if place >= 0:
        return _parts(d)[1][place]
    if _shown(d) == 0:
        raise KeyError(key)
    value = _made(d)
    _set(d, key, value)
    return value

def _contains(d, key):
    return _find(d, key, _hash(key)) >= 0

def _remove(d, place):
    keys, values, hashes, table, state = _parts(d)
    hashes[place] = ${GONE}
    state[0] -= 1

def _delete(d, key):
    place = _find(d, key, _hash(key))
    if place < 0:
        raise KeyError(key)
    _remove(d, place)

def get(d, key, default=None):
    place = _find(d, key, _hash(key))
    if place < 0:
        return default
    return _parts(d)[1][place]

def pop(d, key, default=...):
    place = _find(d, key, _hash(key))
    if place < 0:
        if default is ...:
            raise KeyError(key)
        return default
    _remove(d, place)
    return _parts(d)[1][place]

def popitem(d):
    keys, values, hashes, table, state = _parts(d)
    if state[0] == 0:
        raise KeyError("popitem(): dictionary is empty")
    place = state[1] - 1
    while hashes[place] == ${GONE}:
        place -= 1
    _remove(d, place)
    state[1] = place
    return keys[place], values[place]

def setdefault(d, key, default):
    place = _find(d, key, _hash(key))
    if place >= 0:
        return _parts(d)[1][place]
    _set(d, key, default)
    return default

def _put_pair(d, pair):
    key, value = pair
    _set(d, _fit(d, key), _fit_value(d, value))

def _put_pairs(d, pairs):
    for pair in pairs:
        _put_pair(d, pair)

def _put_all(d, other):
    _put_pairs(d, other.items())

def copy(d):
    result = _empty_like(d)
    _put_all(result, d)
    return result

def clear(d):
    keys, values, hashes, table, state = _parts(d)
    while len(keys) > 0:
        keys.pop()
        values.pop()
        hashes.pop()
    for slot in range(len(table)):
        table[slot] = 0
    state[0] = 0
    state[1] = 0
    state[2] = 0

def _places(d, count, step):
    keys, values, hashes, table, state = _parts(d)
    place = 0 if step > 0 else len(keys) - 1
    while True:
        if state[0] != count:
            raise RuntimeError("dictionary changed size during iteration")
        while 0 <= place < len(keys) and hashes[place] == ${GONE}:
            place += step
        if not 0 <= place < len(keys):
            return
        yield place
        place += step

def _keys(d, step):
    return _each(_parts(d)[0], _places(d, len(d), step))

def _values(d, step):
    return _each(_parts(d)[1], _places(d, len(d), step))

def _each(items, places):
    for place in places:
        yield items[place]

def _items(d, step):
    keys, values, hashes, table, state = _parts(d)
    return _pairs(keys, values, _places(d, len(d), step))

def _pairs(keys, values, places):
    for place in places:
        yield keys[place], values[place]

def _equal(left, right) -> bool:
    if len(left) != len(right):
        return False
    for key, value in left.items():
        place = _find(right, key, _hash(key))
        if place < 0 or value != _parts(right)[1][place]:
            return False
    return True

def _text(d) -> str:
    text = "{"
    for key, value in d.items():
        if len(text) > 1:
            text += ", "
        text += repr(key) + ": " + repr(value)
    return text + "}"

def _default_text(d) -> str:
    shown = _shown(d)
    factory = "<class '" + _class_name(d) + "'>" if shown == 1 else "<function <lambda>>"
    return "defaultdict(" + ("None" if shown == 0 else factory) + ", " + _text(d) + ")"

def _hash_of_instance(value) -> int:
    return ${HASH_OF_NONE} if value is None else _hash_fields(value)

def _hash_of_each(items) -> int:
    # The same as that of a tuple with the types of its elements.
    total = _hash(items[0]) if len(items) > 0 else 0
    for place in range(1, len(items)):
        total = _mixed(total, _hash(items[place]))
    return total
`;
