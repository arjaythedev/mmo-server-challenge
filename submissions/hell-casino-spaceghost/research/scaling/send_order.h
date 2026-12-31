/* Optional replay diagnostic. The referee compares delivery to each
 * player's best recent arrival. Isolate one ingredient of that jitter:
 * how far the last packet moves back in its port's queue as players walk.
 * Measure the fraction of this tick's IPv4 bytes, independent of CPU speed
 * or an assumed link rate. An entry per viewer keeps the hot paths disjoint. */
typedef struct {
    uint64_t offset;
    uint32_t session;
    unsigned best, previous;
} Departure;

static Departure *departures;
static uint64_t deltas[10001], observations;

static void sample_order(void) {
    for (unsigned i = 0; i < count; ++i) {
        Departure *d = departures + i;
        if (!d->offset) continue;
        Traffic t = per_port[guest_port(i)].value;
        uint64_t total = t.bytes + 28 * t.datagrams;
        if (d->offset > total) abort();
        unsigned pos = (unsigned)((10000 * d->offset + total / 2) / total);
        d->offset = 0;
        if (!guests[i].session || d->session != guests[i].session || step == warm) {
            d->session = guests[i].session;
            d->best = d->previous = 10000;
        } else if (step % 600 == 0) {
            d->previous = d->best;
            d->best = 10000;
        }
        if (pos < d->best) d->best = pos;
        unsigned first = d->best < d->previous ? d->best : d->previous;
        ++deltas[pos - first];
        ++observations;
    }
}

static void report_order(void) {
    uint64_t n = 0;
    unsigned i = 0;
    const unsigned percentiles[] = {50, 95, 99};
    printf(",\"order_samples\":%llu", (unsigned long long)observations);
    for (unsigned j = 0; j < 3; ++j) {
        while (n * 100 < observations * percentiles[j]) n += deltas[i++];
        printf(",\"order_p%u_pct\":%.2f", percentiles[j], i ? (i-1) / 100.0 : 0.0);
    }
}
