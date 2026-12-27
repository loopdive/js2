def first(items, wanted):
    for item in items:
        if item == wanted:
            found = item
            break
    else:
        found = "nothing"
    return found


def returns(items):
    for item in items:
        if item is None:
            return "none"
    else:
        return len(items)


def rows(table):
    for row in table:
        for cell in row:
            if not cell:
                break
        else:
            print("full", row)
            continue
        print("gap", row)


def leaves(table):
    for row in table:
        for cell in row:
            print(cell)
        else:
            break
    else:
        print("never")
    print("left")


def counts(n):
    while n:
        n = n - 1
        if n == 5:
            break
    else:
        return "down"
    return n



print(first([1, "a", 2.5], "a"), first({"k": 1}, "x"), first("text", "x"), first([], 1))
print(returns([1, 2]), returns([1, None]), returns(()))
rows([[1, "a"], ["", 2], []])
leaves([[1, [2]], [3]])
print(counts(3), counts(9), counts(2.0))
