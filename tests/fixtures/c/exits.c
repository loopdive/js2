#include <stdio.h>

/* Overlapping exits. Both loop control and switch control still use their own targets. */
static int pick(int n) {
    int score = n * 10;
    int start = n + 1;
    for (int i = 0; i < 4; i++) {
        if (i == 0) continue;
        switch (n) {
            case 0: goto error;
            case 1: break;
            case 2: goto done;
        }
        score++;
        if (n == 3 && i == 2) goto error;
    }
    if (n == 1) goto done;
    score += 100;
error:
    score += 5;
done:
    return score + start;
}

int main(void) {
    for (int n = 0; n < 5; n++) printf("%d\n", pick(n));
    return 0;
}
