/*
 * winmm proxy for QQ 9.9.36 — probe build.
 *
 * Purpose: prove the side-load channel and observe V8 compilation without
 * changing any script. It forwards the only WINMM import of QQ.exe
 * (timeGetTime), then hooks v8::ScriptCompiler::Compile* and writes what it
 * sees to %TEMP%\qqbridge-v8.log.
 *
 * Build (zig cc):
 *   zig cc -shared -o winmm.dll winmm_probe.c minhook/src/*.c ...
 */
#include <windows.h>
#include <stdio.h>
#include <stdarg.h>
#include <stdint.h>
#include <string.h>
#include "MinHook.h"

/* ---- the single forwarded import ---- */
typedef DWORD(WINAPI *pfn_timeGetTime)(void);
static pfn_timeGetTime g_real_timeGetTime = NULL;

__declspec(dllexport) DWORD WINAPI timeGetTime(void)
{
    if (!g_real_timeGetTime) {
        HMODULE m = LoadLibraryW(L"C:\\Windows\\System32\\winmm.dll");
        if (m) g_real_timeGetTime = (pfn_timeGetTime)GetProcAddress(m, "timeGetTime");
    }
    return g_real_timeGetTime ? g_real_timeGetTime() : 0;
}

/* ---- logging ---- */
static CRITICAL_SECTION g_lock;
static wchar_t g_log[MAX_PATH];

static void logLine(const char* fmt, ...)
{
    char buf[2048];
    va_list ap;
    va_start(ap, fmt);
    int n = _vsnprintf(buf, sizeof(buf) - 2, fmt, ap);
    va_end(ap);
    if (n < 0) return;
    buf[n++] = '\n';
    buf[n] = 0;

    EnterCriticalSection(&g_lock);
    HANDLE h = CreateFileW(g_log, FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE,
                           NULL, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (h != INVALID_HANDLE_VALUE) {
        DWORD written = 0;
        SetFilePointer(h, 0, NULL, FILE_END);
        WriteFile(h, buf, (DWORD)n, &written, NULL);
        CloseHandle(h);
    }
    LeaveCriticalSection(&g_lock);
}

static void logInit(void)
{
    DWORD pid = GetCurrentProcessId();
    wchar_t tmp[MAX_PATH] = {0};
    GetTempPathW(MAX_PATH, tmp);
    _snwprintf(g_log, MAX_PATH, L"%sqqbridge-v8.log", tmp);
    InitializeCriticalSection(&g_lock);
    logLine("---- pid=%lu probe start ----", (unsigned long)pid);
}

/* ---- V8 symbol names (mangled, x64) ---- */
#define SYM_COMPILE \
    "?Compile@ScriptCompiler@v8@@SA?AV?$MaybeLocal@VScript@v8@@@2@V?$Local@VContext@v8@@@2@PEAVSource@12@W4CompileOptions@12@W4NoCacheReason@12@@Z"
#define SYM_COMPILE_UNBOUND \
    "?CompileUnboundScript@ScriptCompiler@v8@@SA?AV?$MaybeLocal@VUnboundScript@v8@@@2@PEAVIsolate@2@PEAVSource@12@W4CompileOptions@12@W4NoCacheReason@12@@Z"
#define SYM_COMPILE_MODULE \
    "?CompileModule@ScriptCompiler@v8@@SA?AV?$MaybeLocal@VModule@v8@@@2@PEAVIsolate@2@PEAVSource@12@W4CompileOptions@12@W4NoCacheReason@12@@Z"
#define SYM_COMPILE_FUNCTION \
    "?CompileFunction@ScriptCompiler@v8@@SA?AV?$MaybeLocal@VFunction@v8@@@2@V?$Local@VContext@v8@@@2@PEAVSource@12@_KQEAV?$Local@VString@v8@@@2@2QEAV?$Local@VObject@v8@@@2@W4CompileOptions@12@W4NoCacheReason@12@@Z"
#define SYM_ISOLATE_GET_CURRENT "?GetCurrent@Isolate@v8@@SAPEAV12@XZ"
#define SYM_UTF8_CTOR "??0Utf8Value@String@v8@@QEAA@PEAVIsolate@2@V?$Local@VValue@v8@@@2@@Z"
#define SYM_UTF8_PTR "??BUtf8Value@String@v8@@QEBAPEBDXZ"
#define SYM_UTF8_LEN "?length@Utf8Value@String@v8@@QEBAHXZ"
#define SYM_UTF8_DTOR "??1Utf8Value@String@v8@@QEAA@XZ"
#define SYM_IS_STRING "?IsString@Value@v8@@QEBA_NXZ"
#define SYM_NEW_UTF8 \
    "?NewFromUtf8@String@v8@@SA?AV?$MaybeLocal@VString@v8@@@2@PEAVIsolate@2@PEBDW4NewStringType@2@H@Z"

typedef void* (*fn_isolate_get_current)(void);
typedef void (*fn_utf8_ctor)(void* self, void* isolate, void* local_value);
typedef const char* (*fn_utf8_ptr)(void* self);
typedef int (*fn_utf8_len)(void* self);
typedef void (*fn_utf8_dtor)(void* self);
typedef unsigned char (*fn_is_string)(void* value);
typedef void (*fn_new_utf8)(void* sret, void* isolate, const char* data, int type, int length);

static fn_isolate_get_current v8_get_current;
static fn_utf8_ctor v8_utf8_ctor;
static fn_utf8_ptr v8_utf8_ptr;
static fn_utf8_len v8_utf8_len;
static fn_utf8_dtor v8_utf8_dtor;
static fn_is_string v8_is_string;

/* Probe layout: SnowCat measured Source* as the 3rd argument and the
 * Local<String> at offset 0 for 9.9.37. 9.9.36 uses the same V8 major, but the
 * probe writes all five arguments so the layout can be confirmed. */
static volatile LONG g_calls = 0;
static volatile LONG g_dumped = 0;

static void writeScript(const char* text, size_t len, const char* tag)
{
    if (!text || len == 0) return;
    if (len > (2u << 20)) return;
    wchar_t dir[MAX_PATH];
    GetTempPathW(MAX_PATH, dir);
    wchar_t path[MAX_PATH];
    _snwprintf(path, MAX_PATH, L"%sqqbridge-script-%ld.js", dir,
               InterlockedIncrement(&g_dumped));
    HANDLE h = CreateFileW(path, GENERIC_WRITE, FILE_SHARE_READ,
                           NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (h != INVALID_HANDLE_VALUE) {
        DWORD written = 0;
        WriteFile(h, text, (DWORD)len, &written, NULL);
        CloseHandle(h);
    }
    char head[160];
    size_t i = 0;
    for (; i + 1 < sizeof(head) && i < len; i++) {
        char c = text[i];
        head[i] = (c >= 32 && c < 127) ? c : '.';
    }
    head[i] = 0;
    logLine("script tag=%s len=%llu head=%s", tag, (unsigned long long)len, head);
}

static void inspect(void* a1, void* a2, void* a3, void* a4, void* a5, const char* tag)
{
    LONG call = InterlockedIncrement(&g_calls);
    if (call <= 3) {
        logLine("call tag=%s a1=%p a2=%p a3=%p a4=%p a5=%p", tag, a1, a2, a3, a4, a5);
    }
    if (call > 200) return;

    void* source = a3; /* probe: confirm from the log */
    if (!source) return;

    void* isolate = v8_get_current ? v8_get_current() : NULL;
    if (!isolate) return;

    void* candidate = *(void**)source;
    if (!candidate || (uintptr_t)candidate & 7) return;
    if (!v8_is_string || !v8_is_string(candidate)) return;

    unsigned char holder[128] = {0};
    v8_utf8_ctor(holder, isolate, candidate);
    const char* text = v8_utf8_ptr(holder);
    int len = v8_utf8_len(holder);
    if (text && len > 0 && len < (8 << 20)) {
        writeScript(text, (size_t)len, tag);
    }
    v8_utf8_dtor(holder);
}

typedef uint64_t (*fn5)(void*, void*, void*, void*, void*);
typedef uint64_t (*fn8)(void*, void*, void*, void*, void*, void*, void*, void*);

static fn5 orig_compile;
static fn5 orig_compile_unbound;
static fn5 orig_compile_module;
static fn8 orig_compile_function;

static uint64_t det_compile(void* a1, void* a2, void* a3, void* a4, void* a5)
{
    inspect(a1, a2, a3, a4, a5, "Compile");
    return orig_compile(a1, a2, a3, a4, a5);
}
static uint64_t det_compile_unbound(void* a1, void* a2, void* a3, void* a4, void* a5)
{
    inspect(a1, a2, a3, a4, a5, "Unbound");
    return orig_compile_unbound(a1, a2, a3, a4, a5);
}
static uint64_t det_compile_module(void* a1, void* a2, void* a3, void* a4, void* a5)
{
    inspect(a1, a2, a3, a4, a5, "Module");
    return orig_compile_module(a1, a2, a3, a4, a5);
}
static uint64_t det_compile_function(void* a1, void* a2, void* a3, void* a4, void* a5, void* a6, void* a7, void* a8)
{
    inspect(a1, a2, a3, a4, a5, "Function");
    return orig_compile_function(a1, a2, a3, a4, a5, a6, a7, a8);
}

static DWORD WINAPI initThread(LPVOID param)
{
    (void)param;
    logInit();

    HMODULE qqnt = NULL;
    for (int i = 0; i < 1200 && !qqnt; i++) {
        qqnt = GetModuleHandleW(L"QQNT.dll");
        if (!qqnt) Sleep(50);
    }
    if (!qqnt) {
        logLine("QQNT.dll never loaded");
        return 1;
    }
    logLine("QQNT.dll loaded at %p", (void*)qqnt);

    v8_get_current = (fn_isolate_get_current)GetProcAddress(qqnt, SYM_ISOLATE_GET_CURRENT);
    v8_utf8_ctor = (fn_utf8_ctor)GetProcAddress(qqnt, SYM_UTF8_CTOR);
    v8_utf8_ptr = (fn_utf8_ptr)GetProcAddress(qqnt, SYM_UTF8_PTR);
    v8_utf8_len = (fn_utf8_len)GetProcAddress(qqnt, SYM_UTF8_LEN);
    v8_utf8_dtor = (fn_utf8_dtor)GetProcAddress(qqnt, SYM_UTF8_DTOR);
    v8_is_string = (fn_is_string)GetProcAddress(qqnt, SYM_IS_STRING);
    logLine("symbols get_current=%p utf8=%p/%p/%p is_string=%p", v8_get_current, v8_utf8_ctor,
            v8_utf8_ptr, v8_utf8_len, v8_is_string);

    if (MH_Initialize() != MH_OK) {
        logLine("MH_Initialize failed");
        return 1;
    }

    struct {
        const char* name;
        void* detour;
        void** original;
        const char* tag;
    } hooks[] = {
        {SYM_COMPILE, (void*)det_compile, (void**)&orig_compile, "Compile"},
        {SYM_COMPILE_UNBOUND, (void*)det_compile_unbound, (void**)&orig_compile_unbound, "Unbound"},
        {SYM_COMPILE_MODULE, (void*)det_compile_module, (void**)&orig_compile_module, "Module"},
        {SYM_COMPILE_FUNCTION, (void*)det_compile_function, (void**)&orig_compile_function, "Function"},
    };

    int installed = 0;
    for (int i = 0; i < 4; i++) {
        void* target = (void*)GetProcAddress(qqnt, hooks[i].name);
        if (!target) {
            logLine("missing export %s", hooks[i].tag);
            continue;
        }
        if (MH_CreateHook(target, hooks[i].detour, hooks[i].original) == MH_OK) installed++;
        else logLine("hook failed %s", hooks[i].tag);
    }
    if (!installed) {
        logLine("no hooks installed");
        return 1;
    }
    MH_EnableHook(MH_ALL_HOOKS);
    logLine("probe ready, hooks=%d", installed);
    return 0;
}

BOOL WINAPI DllMain(HMODULE module, DWORD reason, LPVOID reserved)
{
    (void)reserved;
    if (reason == DLL_PROCESS_ATTACH) {
        DisableThreadLibraryCalls(module);
        HANDLE thread = CreateThread(NULL, 0, initThread, NULL, 0, NULL);
        if (thread) CloseHandle(thread);
    }
    return TRUE;
}
