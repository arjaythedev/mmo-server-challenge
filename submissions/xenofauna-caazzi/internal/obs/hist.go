package obs

// Histogram is a fixed-bucket microsecond histogram. It is not safe for
// concurrent use; the tick histograms have a single writer (the tick
// goroutine) and are copied by value at publication time.
type Histogram struct {
	Buckets [13]uint64
	Count   uint64
	Sum     uint64
	Max     uint64
}

// bounds holds the inclusive upper bound of every non-overflow bucket.
// Buckets[12] is the overflow bucket for values above bounds[11]. The
// 100 ms and 250 ms buckets keep the 2,000-player tail resolvable instead of
// collapsing everything above 50 ms into Max.
var bounds = [12]uint64{50, 100, 250, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 250000}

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
	h.Buckets[12]++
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
			if i == len(bounds) {
				return h.Max
			}
			return bounds[i]
		}
	}
	return h.Max
}
