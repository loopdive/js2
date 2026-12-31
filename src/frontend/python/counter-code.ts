// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a `Counter` does beyond a dictionary, whose code (`dictionary-code.ts`) this goes on. */
export const COUNTERS = `
def _count_of(d, key):
    place = _find(d, key, _hash(key))
    return _parts(d)[1][place] if place >= 0 else 0

def _add(d, key, count) -> None:
    place = _find(d, key, _hash(key))
    if place >= 0:
        _parts(d)[1][place] += count
    else:
        _set(d, key, count)

def _count_each(d, values, sign) -> None:
    for value in values:
        _add(d, _fit(d, value), sign)

def _count_all(d, counts, sign) -> None:
    for key, count in counts.items():
        _add(d, _fit(d, key), count * sign)

def _drop(d, key) -> None:
    place = _find(d, key, _hash(key))
    if place >= 0:
        _remove(d, place)

def total(d):
    return sum(d.values())

def elements(d):
    for key, count in d.items():
        for _ in range(count):
            yield key

def most_common(d, n=None):
    pairs = sorted(d.items(), key=lambda pair: pair[1], reverse=True)
    return pairs if n is None else pairs[:max(n, 0)]

def _counter_text(d) -> str:
    text = ""
    for key, count in most_common(d):
        text += (", " if text else "") + repr(key) + ": " + repr(count)
    return "Counter({" + text + "})" if text else "Counter()"

def _same_counts(left, right) -> bool:
    for key, count in left.items():
        if _count_of(right, key) != count:
            return False
    for key, count in right.items():
        if _count_of(left, key) != count:
            return False
    return True

def _sum(left, right):
    result = _empty_like(left)
    for key, count in left.items():
        _note_count(result, key, count + _count_of(right, key))
    for key, count in right.items():
        if not _contains(left, key):
            _note_count(result, key, count)
    return result

def _difference(left, right):
    result = _empty_like(left)
    for key, count in left.items():
        _note_count(result, key, count - _count_of(right, key))
    for key, count in right.items():
        if not _contains(left, key):
            _note_count(result, key, 0 - count)
    return result

def _union(left, right):
    result = _empty_like(left)
    for key, count in left.items():
        _note_count(result, key, max(count, _count_of(right, key)))
    for key, count in right.items():
        if not _contains(left, key):
            _note_count(result, key, count)
    return result

def _intersection(left, right):
    result = _empty_like(left)
    for key, count in left.items():
        _note_count(result, key, min(count, _count_of(right, key)))
    return result

def _note_count(d, key, count) -> None:
    if count > 0:
        _set(d, key, count)

def _add_counts(d, other) -> None:
    _count_all(d, other, 1)
    _keep_positive(d)

def _take_counts(d, other) -> None:
    _count_all(d, other, -1)
    _keep_positive(d)

def _raise_counts(d, other) -> None:
    for key, count in other.items():
        if count > _count_of(d, key):
            _set(d, key, count)
    _keep_positive(d)

def _lower_counts(d, other) -> None:
    for key, count in d.items():
        if _count_of(other, key) < count:
            _set(d, key, _count_of(other, key))
    _keep_positive(d)

def _keep_positive(d) -> None:
    keys, values, hashes, table, state = _parts(d)
    for place in range(len(keys)):
        if hashes[place] != ${2 ** 40} and values[place] <= 0:
            _remove(d, place)
`;
