/* Replay harness only. The simulation's next input is generated from
 * the preceding output. Join the separate senders before advancing the
 * synthetic clock so every guest observes exactly the same tick. */
#define net_open open_ports
#define net_wait wait_until_tick
#include "../../linux.c"
#undef net_wait
#undef net_open

int net_open(void) {
    /* replay.c disables senders for a production binary. Only this
     * harness adds a barrier and opts back into dedicated senders. */
    const char *count = getenv("CROWD_SENDERS");
    if (!count || setenv("FANOUT_SENDERS", count, 1)) return -1;
    return open_ports();
}

void net_wait(uint64_t deadline) {
    for (int i = 0; async_started && i < sender_count; ++i) {
        Sender *s = &senders[i];
        pthread_mutex_lock(&s->lock);
        while (s->completed < s->queued) pthread_cond_wait(&s->returned, &s->lock);
        pthread_mutex_unlock(&s->lock);
    }
    wait_until_tick(deadline);
}
