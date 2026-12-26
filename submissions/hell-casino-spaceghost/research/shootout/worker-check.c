// Run each worker count in its own process; net_open starts the persistent pool.
#include "linux.h"
#include <assert.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdlib.h>

static unsigned tick;
static atomic_uint hits[16];

static void accept_port(int worker, int port) {
    assert(worker >= 0 && worker < 16 && port >= 0 && port < 16);
    if ((tick + (unsigned)port) % 5 == 0) sched_yield();
    assert(atomic_fetch_add(&hits[port], 1) == tick);
}

int main(void) {
    assert(net_open() == 0);
    for (tick = 0; tick < 2000; ++tick) {
        // Alternate the synchronous short path and the parallel port queue.
        net_fanout(accept_port, tick % 2 ? 1500 : 0);
        for (int port = 0; port < 16; ++port) assert(atomic_load(&hits[port]) == tick + 1);
    }
    return 0;
}
