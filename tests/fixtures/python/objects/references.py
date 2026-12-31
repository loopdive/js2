SIZE = 20000
TIMES = 50
kept = None


def same(value):
    return value


def early(values, wanted):
    for value in values:
        if value is wanted:
            return value
        if len(value) < 0:
            break
    return None


def paths(big, flag):
    global kept
    third = None
    copy = big + [flag]
    copy = same(copy)
    copy += [1]
    kept = copy[1:]
    other = copy[:] if flag else big
    first, second = [other[2:], big[3:]]
    first, second = second, first
    if len(first[4:]) > 5 and second[5:]:
        third = first[6:] or second
    for piece in (big[7:], big[8:]):
        if len(piece) > 9:
            continue
        break
    found = early([big[9:], first], first)
    text = f"{len(big[10:])}{len(found)!s:>9}"
    while len(big[11:]) < 0:
        pass
    big = big[12:]
    fourth = (first, fifth) = [big[1:], third]
    fifth = table = fourth[0:]
    table = {"a": big[13:]}
    table["a"] = table["a"][1:]
    del table["a"]
    return third


def run(times):
    size = 0
    for i in range(times):
        size = len(paths([0] * SIZE, i % 2 == 0))
    return size


print(run(TIMES), len(kept))
