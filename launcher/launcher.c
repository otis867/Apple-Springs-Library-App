/* Tiny native launcher so the program can be started by double-clicking in a Linux file manager
 * (file managers run real programs, but often just open shell scripts as text).
 * It runs app/launcher/<SCRIPT> next to this executable with bash. */
#include <libgen.h>
#include <limits.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

int main(void) {
    char exe[PATH_MAX], script[PATH_MAX];
    ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1);
    if (n < 0) return 1;
    exe[n] = '\0';
    snprintf(script, sizeof script, "%s/app/launcher/%s", dirname(exe), SCRIPT);
    execl("/bin/bash", "bash", script, (char *)NULL);
    execl("/usr/bin/env", "env", "bash", script, (char *)NULL);
    return 127;
}
