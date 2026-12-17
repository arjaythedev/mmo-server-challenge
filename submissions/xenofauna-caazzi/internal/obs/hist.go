package obs

// Histogram is a fixed-bucket microsecond histogram. It is not safe for
// concurrent use; the tick histograms have a single writer (the tick
// goroutine) and are copied by value at publication time.
type Histogram struct {
	Buckets [numBuckets]uint64
	Count   uint64
	Sum     uint64
	Max     uint64
}

const (
	// overflowBucket is the index of the bucket for values above the last
	// bound. It equals len(bounds).
	overflowBucket = numBuckets - 1
	numBuckets     = len(bounds) + 1
)

// bounds holds the inclusive upper bound of every non-overflow bucket, in
// microseconds. The buckets between 10 ms and 100 ms resolve the slow-tick
// transition, and the buckets up to 2 s keep multi-second stalls visible
// instead of collapsing everything above 250 ms into the overflow bucket.
var bounds = [...]uint64{
	50, 100, 250, 500, 1000, 2000, 5000,
	10000, 15000, 20000, 30000, 40000, 50000, 75000, 100000,
	150000, 200000, 250000, 500000, 1000000, 2000000,
}

// merge adds other into h: buckets, Count and Sum are summed and Max keeps
// the larger maximum. The histograms are cumulative, so merging preserves
// exact totals across per-handle buffers.
func (h *Histogram) merge(other Histogram) {
	for i := range h.Buckets {
		h.Buckets[i] += other.Buckets[i]
	}
	h.Count += other.Count
	h.Sum += other.Sum
	if other.Max > h.Max {
		h.Max = other.Max
	}
}

// Observe records one sample in microseconds.
func (h *Histogram) Observe(us uint64) {
	if us > h.Max {
		h.Max = us
	}
	h.Count++
	h.Sum += us
	for i, b := range bounds {
		if us <= b {
			h.Buckets[i]++
			return
		}
	}
	h.Buckets[overflowBucket]++
}

// Percentile returns the upper bound of the bucket containing the requested
// quantile, or Max for the overflow bucket. It returns 0 when empty. q is
// clamped to [0, 1].
func (h Histogram) Percentile(q float64) uint64 {
	if h.Count == 0 {
		return 0
	}
	if q < 0 {
		q = 0
	}
	if q > 1 {
		q = 1
	}

	// Nearest-rank: q=0 lands on the first sample, q=1 on the last.
	rank := uint64(q * float64(h.Count))
	if q*float64(h.Count) > float64(rank) {
		rank++
	}
	if rank == 0 {
		rank = 1
	}

	var cum uint64
	for i, n := range h.Buckets {
		cum += n
		if cum >= rank {
			if i == overflowBucket {
				return h.Max
			}
			return bounds[i]
		}
	}
	return h.Max
}
