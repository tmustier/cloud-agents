#include <stddef.h>
#include <stdint.h>

extern void *blood_alloc(size_t size, size_t align);
extern void blood_free(void *ptr, size_t size);

static uint64_t g_state = 0;
static uint32_t g_res_ptr = 0;
static uint32_t g_res_len = 0;
static uint32_t g_res_flags = 0;

uint64_t fr_get_state(void) { return g_state; }
void fr_set_state(uint64_t h) { g_state = h; }

void fr_set_result(uint32_t ptr, uint32_t len, uint32_t flags) {
    g_res_ptr = ptr;
    g_res_len = len;
    g_res_flags = flags;
}

uint32_t fr_res_ptr(void) { return g_res_ptr; }
uint32_t fr_res_len(void) { return g_res_len; }
uint32_t fr_res_flags(void) { return g_res_flags; }

uint32_t fr_alloc(uint32_t len) {
    if (len == 0) return 0;
    return (uint32_t)(uintptr_t)blood_alloc((size_t)len, 16);
}

void fr_dealloc(uint32_t ptr, uint32_t len) {
    if (ptr != 0 && len > 0) {
        blood_free((void *)(uintptr_t)ptr, (size_t)len);
    }
}

uint32_t fr_slice_ptr(const uint8_t *ptr, size_t len) {
    return len == 0 ? 0 : (uint32_t)(uintptr_t)ptr;
}
