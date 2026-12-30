def place(row, size, columns, left, right):
    if row == size:
        return 1
    count = 0
    for column in range(size):
        if not columns[column] and not left[row + column] and not right[row - column + size]:
            columns[column] = True
            left[row + column] = True
            right[row - column + size] = True
            count += place(row + 1, size, columns, left, right)
            columns[column] = False
            left[row + column] = False
            right[row - column + size] = False
    return count


def run(size):
    return place(0, size, [False] * size, [False] * (2 * size), [False] * (2 * size + 1))
