// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Sets, written in Python without types (`generic.ts`). The parts of one (`_parts`): the elements, the hash of each, a table,
 * open addressed, and three numbers (`STATE` in `sets.ts`): how many elements there are, how many slots of the table
 * are not 0, and where `pop` goes on. A slot has the place of an element in the lists plus 1, or minus that once the
 * element is gone.
 *
 * A program can see the order of the table, so each step is the one of CPython 3.13 (`Objects/setobject.c`): the search
 * looks at ten slots in a row before it jumps, and the table grows at the same moments to the same sizes.
 */
export const SETS = `
def _look(s, key, hash):
    # The slot of key; for a key that is not there minus 1 minus the slot that it would get.
    keys, hashes, table, state = _parts(s)
    size = len(table)
    slot = _slot(hash, size)
    free = -1
    rest = hash
    jumps = 0
    while True:
        for place in range(slot, slot + 10 if slot + 9 < size else slot + 1):
            entry = table[place]
            if entry == 0:
                return -1 - (place if free < 0 else free)
            if entry < 0:
                free = place
            elif hashes[entry - 1] == hash and keys[entry - 1] == key:
                return place
        rest = rest // 32
        jumps += 1
        if jumps == 3 and rest < 0:
            # CPython shifts 64 bits without a sign. The bits that differ get into a table from here on.
            rest += 2 ** 49
        slot = _slot(slot * 5 + 1 + rest, size)

def _resize(s, least):
    keys, hashes, table, state = _parts(s)
    size = 8
    while size <= least:
        size *= 2
    if size == 8 and len(table) == 8 and state[0] == state[1]:
        return
    count = len(keys)
    for entry in table:
        if entry > 0:
            keys.append(keys[entry - 1])
            hashes.append(hashes[entry - 1])
    for place in range(state[0]):
        keys[place] = keys[count + place]
        hashes[place] = hashes[count + place]
    _shorten(keys, state[0])
    _shorten(hashes, state[0])
    _empty_table(table, size)
    state[1] = state[0]
    for place in range(state[0]):
        table[-1 - _look(s, keys[place], hashes[place])] = place + 1

def _shorten(items, size):
    while len(items) > size:
        items.pop()

def _empty_table(table, size):
    _shorten(table, size)
    for slot in range(len(table)):
        table[slot] = 0
    while len(table) < size:
        table.append(0)

def _insert(s, key, hash, slot):
    keys, hashes, table, state = _parts(s)
    state[0] += 1
    gone = -table[slot]
    if gone > 0:
        keys[gone - 1] = key
        hashes[gone - 1] = hash
        table[slot] = gone
        return
    keys.append(key)
    hashes.append(hash)
    table[slot] = len(keys)
    state[1] += 1
    if state[1] * 5 >= (len(table) - 1) * 3:
        _resize(s, _roomy(state[0]))

def _roomy(count):
    return count * 2 if count > 50000 else count * 4

def _drop(s, slot):
    keys, hashes, table, state = _parts(s)
    table[slot] = -table[slot]
    state[0] -= 1

def _put(s, key, hash):
    slot = _look(s, key, hash)
    if slot < 0:
        _insert(s, key, hash, -1 - slot)

def _contains(s, key) -> bool:
    return _look(s, key, _hash(key)) >= 0

def add(s, key) -> None:
    _put(s, key, _hash(key))

def discard(s, key) -> None:
    slot = _look(s, key, _hash(key))
    if slot >= 0:
        _drop(s, slot)

def remove(s, key) -> None:
    slot = _look(s, key, _hash(key))
    if slot < 0:
        raise KeyError(key)
    _drop(s, slot)

def pop(s):
    keys, hashes, table, state = _parts(s)
    if state[0] == 0:
        raise KeyError("pop from an empty set")
    slot = _slot(state[2], len(table))
    while table[slot] <= 0:
        slot = slot + 1 if slot + 1 < len(table) else 0
    key = keys[table[slot] - 1]
    _drop(s, slot)
    state[2] = slot + 1
    return key

def clear(s) -> None:
    keys, hashes, table, state = _parts(s)
    _shorten(keys, 0)
    _shorten(hashes, 0)
    _empty_table(table, 8)
    state[0] = 0
    state[1] = 0

def copy(s):
    result = _empty_like(s)
    _merge(result, s)
    return result

def _make_room(s, count):
    keys, hashes, table, state = _parts(s)
    if (state[1] + count) * 5 >= (len(table) - 1) * 3:
        _resize(s, (state[0] + count) * 2)

def _merge(s, other):
    if _is(s, other) or len(other) == 0:
        return
    _make_room(s, len(other))
    if _is_copy_of_table(s, other):
        _take(s, other)
        return
    keys, hashes, table, state = _parts(other)
    for entry in table:
        if entry > 0:
            _put(s, _fit(s, keys[entry - 1]), hashes[entry - 1])

def _is_copy_of_table(s, other):
    keys, hashes, table, state = _parts(s)
    others, other_hashes, other_table, other_state = _parts(other)
    return state[1] == 0 and len(table) == len(other_table) and other_state[0] == other_state[1]

def _take(s, other):
    # s is empty and has a table of the same size.
    keys, hashes, table, state = _parts(s)
    others, other_hashes, other_table, other_state = _parts(other)
    for place in range(len(others)):
        keys.append(_fit(s, others[place]))
        hashes.append(other_hashes[place])
    for slot in range(len(table)):
        table[slot] = other_table[slot]
    state[0] = other_state[0]
    state[1] = other_state[1]

def _become(s, other):
    clear(s)
    _empty_table(_parts(s)[2], len(_parts(other)[2]))
    _take(s, other)

def _folded(s, items):
    # What CPython makes of a set whose elements are constants, before the program runs.
    first = _empty_like(s)
    update(first, items)
    for key in first:
        add(s, key)

def update(s, other) -> None:
    if isinstance(other, (set, frozenset)):
        _merge(s, other)
        return
    if isinstance(other, dict):
        _make_room(s, len(other))
    for key in other:
        add(s, _fit(s, key))

def _union(s, other):
    result = copy(s)
    _add_all(result, s, other)
    return result

def _add_all(copied, s, other):
    # As in CPython, a set that is added to its own copy is not even looked at, which would make room for it.
    if not _is(s, other):
        update(copied, other)

def _keep(result, each, other, wanted):
    keys, hashes, table, state = _parts(each)
    for entry in table:
        if entry > 0:
            key = keys[entry - 1]
            hash = hashes[entry - 1]
            if (_look(other, key, hash) >= 0) == wanted:
                _put(result, _fit(result, key), hash)

def _intersection(s, other):
    result = _empty_like(s)
    if isinstance(other, (set, frozenset)):
        if _is(s, other):
            _merge(result, s)
        elif len(other) > len(s):
            _keep(result, s, other, True)
        else:
            _keep(result, other, s, True)
        return result
    for key in other:
        if _contains(s, key):
            add(result, _fit(s, key))
            if len(result) >= len(s):
                break
    return result

def _difference(s, other):
    if isinstance(other, (set, frozenset, dict)):
        if len(s) // 4 <= len(other):
            result = _empty_like(s)
            if isinstance(other, dict):
                for key in s:
                    if key not in other:
                        add(result, key)
            else:
                _keep(result, s, other, False)
            return result
    rest = copy(s)
    difference_update(rest, other)
    return rest

def difference_update(s, other) -> None:
    if isinstance(other, (set, frozenset)):
        if _is(s, other):
            clear(s)
            return
    for key in other:
        discard(s, key)
    keys, hashes, table, state = _parts(s)
    if state[1] - state[0] > (len(table) - 1) // 4:
        _resize(s, _roomy(state[0]))

def symmetric_difference(s, other):
    result = _empty_like(s)
    update(result, other)
    _toggle(result, s)
    return result

def symmetric_difference_update(s, other) -> None:
    if isinstance(other, (set, frozenset, dict)):
        if _is(s, other):
            clear(s)
        else:
            _toggle(s, other)
    else:
        all = _empty_like(s)
        update(all, other)
        _toggle(s, all)

def _toggle(s, other):
    for key in other:
        hash = _hash(key)
        slot = _look(s, key, hash)
        if slot >= 0:
            _drop(s, slot)
        else:
            _insert(s, _fit(s, key), hash, -1 - slot)

def _at_most(left, right) -> bool:
    if len(left) > len(right):
        return False
    keys, hashes, table, state = _parts(left)
    for entry in table:
        if entry > 0 and _look(right, keys[entry - 1], hashes[entry - 1]) < 0:
            return False
    return True

def _less(left, right) -> bool:
    return len(left) < len(right) and _at_most(left, right)

def _equal(left, right) -> bool:
    return len(left) == len(right) and _at_most(left, right)

def issubset(s, other) -> bool:
    if isinstance(other, (set, frozenset)):
        return _at_most(s, other)
    return len(_intersection(s, other)) == len(s)

def issuperset(s, other) -> bool:
    if isinstance(other, (set, frozenset)):
        return _at_most(other, s)
    for key in other:
        if not _contains(s, key):
            return False
    return True

def isdisjoint(s, other) -> bool:
    for key in other:
        if _contains(s, key):
            return False
    return True

def _iterate(s):
    return _each(s, len(s))

def _each(s, count):
    keys, hashes, table, state = _parts(s)
    slot = 0
    while True:
        if state[0] != count:
            raise RuntimeError("Set changed size during iteration")
        while slot < len(table) and table[slot] <= 0:
            slot += 1
        if slot >= len(table):
            return
        yield keys[table[slot] - 1]
        slot += 1

def _hash_of_each(items) -> int:
    # The same as that of a tuple with the types of its elements.
    total = _hash(items[0]) if len(items) > 0 else 0
    for place in range(1, len(items)):
        total = _mixed(total, _hash(items[place]))
    return total

def _hash_of_all(s) -> int:
    # The same in whatever order the elements are.
    keys, hashes, table, state = _parts(s)
    total = len(s)
    for entry in table:
        if entry > 0:
            total = (total + _spread(_mix(_word(hashes[entry - 1] % 4294967296), 0))) % 4294967296
    return _word(total)

def _text(s) -> str:
    text = ""
    for key in s:
        text += (", " if text else "{") + repr(key)
    if isinstance(s, frozenset):
        return "frozenset(" + text + "})" if text else "frozenset()"
    return text + "}" if text else "set()"
`;
