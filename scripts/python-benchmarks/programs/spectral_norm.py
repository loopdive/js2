import math


def cell(i, j):
    return 1.0 / ((i + j) * (i + j + 1) // 2 + i + 1)


def multiply(vector):
    result = []
    for i in range(len(vector)):
        total = 0.0
        for j in range(len(vector)):
            total += cell(i, j) * vector[j]
        result.append(total)
    return result


def multiply_transposed(vector):
    result = []
    for i in range(len(vector)):
        total = 0.0
        for j in range(len(vector)):
            total += cell(j, i) * vector[j]
        result.append(total)
    return result


def run(size):
    u = [1.0] * size
    v = [0.0] * size
    for _round in range(5):
        v = multiply_transposed(multiply(u))
        u = multiply_transposed(multiply(v))
    product = 0.0
    square = 0.0
    for i in range(len(u)):
        product += u[i] * v[i]
        square += v[i] * v[i]
    return math.sqrt(product / square)
