package net

import (
	"context"
	"sync"
)

// outNode is one slot in a socket's bounded writer queue. Nodes are linked in
// FIFO order and freed nodes stay on an intrusive free list, so enqueue,
// dequeue and overflow eviction never allocate and never copy or re-enqueue the
// surviving entries.
type outNode struct {
	d          outbound
	prev, next int32 // FIFO list

	// Candidate lists for overflow eviction. state links STATE-only entries;
	// noEnd links every entry without TICK_END, including STATE-only ones.
	sprev, snext int32
	nprev, nnext int32
}

// outQueue is a fixed-capacity FIFO writer queue. Overflow removes the oldest
// STATE-only datagram, then the oldest datagram without TICK_END, and only then
// the oldest entry. Survivors keep their original order. Push, pop and eviction
// are O(1): the victim is taken from the head of a candidate list instead of
// rebuilding the queue.
type outQueue struct {
	mu    sync.Mutex
	nodes []outNode
	free  int32 // free-list head, -1 when empty
	head  int32 // oldest entry, -1 when empty
	tail  int32 // newest entry, -1 when empty
	// stateHead/stateTail track hasState && !hasTickEnd entries;
	// noEndHead/noEndTail track entries without hasTickEnd.
	stateHead, stateTail int32
	noEndHead, noEndTail int32
	n                    int
	depth                int
	notify               chan struct{}
}

type queuePush struct {
	accepted  bool
	evicted   bool
	victim    outbound
	stateDrop bool
	length    int
}

func isStateOnly(d outbound) bool { return d.hasState && !d.hasTickEnd }
func isNoTickEnd(d outbound) bool { return !d.hasTickEnd }

func newOutQueue(depth int) *outQueue {
	q := &outQueue{
		depth:     depth,
		free:      -1,
		head:      -1,
		tail:      -1,
		stateHead: -1,
		stateTail: -1,
		noEndHead: -1,
		noEndTail: -1,
		notify:    make(chan struct{}, 1),
	}
	if depth <= 0 {
		return q
	}
	q.nodes = make([]outNode, depth)
	for i := range q.nodes {
		node := &q.nodes[i]
		node.prev = -1
		node.sprev, node.snext = -1, -1
		node.nprev, node.nnext = -1, -1
		if i+1 < depth {
			node.next = int32(i + 1)
		} else {
			node.next = -1
		}
	}
	q.free = 0
	return q
}

// unlinkLocked removes node i from every list it belongs to and returns its
// datagram. Caller holds q.mu.
func (q *outQueue) unlinkLocked(i int32) outbound {
	node := &q.nodes[i]
	if node.prev >= 0 {
		q.nodes[node.prev].next = node.next
	} else {
		q.head = node.next
	}
	if node.next >= 0 {
		q.nodes[node.next].prev = node.prev
	} else {
		q.tail = node.prev
	}
	d := node.d
	if isNoTickEnd(d) {
		if node.nprev >= 0 {
			q.nodes[node.nprev].nnext = node.nnext
		} else {
			q.noEndHead = node.nnext
		}
		if node.nnext >= 0 {
			q.nodes[node.nnext].nprev = node.nprev
		} else {
			q.noEndTail = node.nprev
		}
	}
	if isStateOnly(d) {
		if node.sprev >= 0 {
			q.nodes[node.sprev].snext = node.snext
		} else {
			q.stateHead = node.snext
		}
		if node.snext >= 0 {
			q.nodes[node.snext].sprev = node.sprev
		} else {
			q.stateTail = node.sprev
		}
	}
	*node = outNode{prev: -1, next: q.free}
	q.free = i
	q.n--
	return d
}

// pushLocked enqueues d with q.mu held. When the queue is full it evicts one
// entry by priority in O(1); the caller is responsible for releasing the
// victim. It never notifies the writer; the caller does that after unlock.
func (q *outQueue) pushLocked(d outbound) queuePush {
	var res queuePush
	if q.depth == 0 {
		return res
	}
	if q.n == q.depth {
		idx := q.head
		if q.stateHead >= 0 {
			idx = q.stateHead
			res.stateDrop = true
		} else if q.noEndHead >= 0 {
			idx = q.noEndHead
		}
		res.victim = q.unlinkLocked(idx)
		res.evicted = true
	}

	idx := q.free
	node := &q.nodes[idx]
	q.free = node.next
	node.d = d
	node.prev = q.tail
	node.next = -1
	node.sprev, node.snext = -1, -1
	node.nprev, node.nnext = -1, -1
	if q.tail >= 0 {
		q.nodes[q.tail].next = idx
	} else {
		q.head = idx
	}
	q.tail = idx
	if isNoTickEnd(d) {
		node.nprev = q.noEndTail
		if q.noEndTail >= 0 {
			q.nodes[q.noEndTail].nnext = idx
		} else {
			q.noEndHead = idx
		}
		q.noEndTail = idx
	}
	if isStateOnly(d) {
		node.sprev = q.stateTail
		if q.stateTail >= 0 {
			q.nodes[q.stateTail].snext = idx
		} else {
			q.stateHead = idx
		}
		q.stateTail = idx
	}
	q.n++
	res.accepted = true
	res.length = q.n
	return res
}

// push enqueues d without blocking. When the queue is full it evicts one entry
// by priority in O(1); the caller is responsible for releasing the victim.
func (q *outQueue) push(d outbound) queuePush {
	q.mu.Lock()
	wake := q.n == 0 && q.depth > 0
	res := q.pushLocked(d)
	q.mu.Unlock()

	if wake {
		select {
		case q.notify <- struct{}{}:
		default:
		}
	}
	return res
}

// queueBatchResult aggregates the per-datagram push results of one pushBatch
// call. Victims are appended in eviction order to the caller-provided scratch
// slice so the caller can release them after the queue lock is dropped.
type queueBatchResult struct {
	accepted   int
	evicted    int
	stateDrops int
	length     int
	victims    []outbound
}

// pushBatch enqueues dst in FIFO order under one lock acquisition. Each entry
// goes through the same pushLocked path as push, so overflow eviction priority
// and FIFO survivor order are identical to a sequence of push calls. It never
// blocks. Rejected entries (only possible when depth is zero) are counted in
// accepted and left to the caller to drop; victims are appended to victims.
func (q *outQueue) pushBatch(dst []outbound, victims []outbound) queueBatchResult {
	res := queueBatchResult{victims: victims}
	q.mu.Lock()
	wake := q.n == 0 && q.depth > 0
	for i := range dst {
		r := q.pushLocked(dst[i])
		if !r.accepted {
			continue
		}
		res.accepted++
		if r.evicted {
			res.evicted++
			if r.stateDrop {
				res.stateDrops++
			}
			res.victims = append(res.victims, r.victim)
		}
	}
	res.length = q.n
	q.mu.Unlock()

	if wake && res.accepted > 0 {
		select {
		case q.notify <- struct{}{}:
		default:
		}
	}
	return res
}

// tryPop removes and returns the oldest datagram, if any.
func (q *outQueue) tryPop() (outbound, bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.n == 0 {
		return outbound{}, false
	}
	return q.unlinkLocked(q.head), true
}

// pop returns the oldest datagram and panics when the queue is empty.
func (q *outQueue) pop() outbound {
	d, ok := q.tryPop()
	if !ok {
		panic("net: pop from empty writer queue")
	}
	return d
}

// waitPop blocks until a datagram is available or ctx is done.
func (q *outQueue) waitPop(ctx context.Context) (outbound, bool) {
	for {
		q.mu.Lock()
		if q.n > 0 {
			d := q.unlinkLocked(q.head)
			q.mu.Unlock()
			return d, true
		}
		q.mu.Unlock()
		select {
		case <-ctx.Done():
			return outbound{}, false
		case <-q.notify:
		}
	}
}

// popBatch appends up to max entries from the queue to dst and returns the
// extended slice. It never blocks.
func (q *outQueue) popBatch(dst []outbound, max int) []outbound {
	q.mu.Lock()
	for q.n > 0 && len(dst) < max {
		dst = append(dst, q.unlinkLocked(q.head))
	}
	q.mu.Unlock()
	return dst
}

// len returns the number of queued datagrams.
func (q *outQueue) len() int {
	q.mu.Lock()
	n := q.n
	q.mu.Unlock()
	return n
}
