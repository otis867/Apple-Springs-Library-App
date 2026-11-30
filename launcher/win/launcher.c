/*
 * Start Library.exe / Stop Library.exe for Windows: runs the bundled node.exe with launcher\win\<SCRIPT> from the
 * app folder next to this file, without a console window. All the real work is in the .mjs scripts.
 * Build: x86_64-w64-mingw32-gcc -municode -mwindows -Os -s -DSCRIPT=L"start.mjs" launcher.c icon.o -o "Start Library.exe"
 */
#include <windows.h>
#include <wchar.h>

int WINAPI wWinMain(HINSTANCE inst, HINSTANCE prev, PWSTR args, int show) {
  (void)inst; (void)prev; (void)args; (void)show;
  wchar_t dir[MAX_PATH * 4], cmd[MAX_PATH * 10];
  DWORD n = GetModuleFileNameW(NULL, dir, MAX_PATH * 4);
  if (n == 0 || n >= MAX_PATH * 4) return 1;
  wchar_t *slash = wcsrchr(dir, L'\\');
  if (slash) *slash = 0;
  _snwprintf(cmd, MAX_PATH * 10, L"\"%ls\\app\\runtime\\node.exe\" \"%ls\\app\\launcher\\win\\%ls\"", dir, dir, SCRIPT);
  STARTUPINFOW si; PROCESS_INFORMATION pi;
  ZeroMemory(&si, sizeof si); si.cb = sizeof si; ZeroMemory(&pi, sizeof pi);
  if (!CreateProcessW(NULL, cmd, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, dir, &si, &pi)) {
    MessageBoxW(NULL, L"Apple Springs Library could not start. Make sure the whole folder was extracted from the zip "
                      L"(right-click the zip, then Extract All) and try again.", L"Apple Springs Library", MB_ICONERROR);
    return 1;
  }
  CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
  return 0;
}
