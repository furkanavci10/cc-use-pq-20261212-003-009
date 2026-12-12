#define _GNU_SOURCE
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
#include <dlfcn.h>

#define STAGE __attribute__((noinline,noclone))
static unsigned serial;
static uintptr_t base;
static int last = -1;
static int previous_weak;

static STAGE void record(int code, int value, int extra) {
    uintptr_t site = (uintptr_t)__builtin_return_address(0);
    printf("%u %lx %d %d %d\n", serial, (unsigned long)site, code, value, extra);
}

static STAGE int first_echo(int a, int b) {
    record(11, a, b);
    return a;
}

static STAGE int back_echo(int b) {
    record(12, b, -1);
    return b;
}

static STAGE int weak_echo(int a, int b) {
    int selected = a;
    if (selected < 0 || (b >= 0 && abs(b-last) < abs(a-last))) selected = b;
    if (previous_weak || last < 0 || selected < 0 || abs(selected-last) > 5) selected = -1;
    record(13, selected, last);
    return selected;
}

static STAGE int no_return(void) {
    record(14, -1, last);
    return -1;
}

static STAGE int distance(int raw, int zero) {
    int delta = zero - raw;
    record(21, delta, raw);
    return delta;
}

static STAGE int overflow(int raw, int zero) {
    int delta = zero - raw;
    int stop = delta > 0 ? 1000 : -1000;
    record(22, stop, raw);
    return stop;
}

static STAGE void obscured(void) {
    record(23, 0, -1);
}

int main(void) {
    Dl_info info;
    if (!dladdr((void *)&main, &info)) return 5;
    base = (uintptr_t)info.dli_fbase;
    int zero, count;
    if (scanf("%d%d", &zero, &count) != 2 || count < 1 || count > 4096) return 2;
    printf("LIME1 %ld %lx %d\n", (long)getpid(), (unsigned long)base, count);
    for (int index=0; index<count; ++index) {
        int a, b, quality, raw;
        if (scanf("%d%d%d", &a, &b, &quality) != 3) return 3;
        serial = (unsigned)index;
        if (quality == 0 || (a < 0 && b < 0)) raw = no_return();
        else if (quality == 1) raw = weak_echo(a,b);
        else if (a < 0) raw = back_echo(b);
        else raw = first_echo(a,b);
        previous_weak = quality == 1;
        last = raw;
        if (raw < 0) obscured();
        else if (abs(zero - raw) > 1000) overflow(raw,zero);
        else distance(raw,zero);
    }
    printf("END %d\n", count);
    return ferror(stdout) ? 4 : 0;
}
