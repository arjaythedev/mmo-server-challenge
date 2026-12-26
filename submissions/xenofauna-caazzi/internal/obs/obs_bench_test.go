package obs

import (
	"sync"
	"testing"
	"time"
)

// BenchmarkObserverContention measures the hot histogram path with one
// Observer handle per worker: 16 readers, 16 writers and one scheduler. Each
// unit of b.N is one worker observation batch, distributed across all 33
// workers, so ns/op reflects wall time per batch with contention.
func BenchmarkObserverContention(b *testing.B) {
	const (
		readers    = 16
		writers    = 16
		schedulers = 1
		workers    = readers + writers + schedulers
	)

	r := New(true)
	handles := make([]*Observer, workers)
	for i := range handles {
		handles[i] = r.Observer()
		if handles[i] == nil {
			b.Fatal("Observer() = nil for enabled recorder")
		}
	}

	counts := make([]int, workers)
	base := b.N / workers
	rem := b.N % workers
	for i := range counts {
		counts[i] = base
		if i < rem {
			counts[i]++
		}
	}

	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			o := handles[i]
			n := counts[i]
			<-start
			switch {
			case i < readers:
				for j := 0; j < n; j++ {
					o.ObserveReadSyscall(120)
					o.ObserveReadProcess(80)
				}
			case i < readers+writers:
				for j := 0; j < n; j++ {
					o.ObserveQueueAge(450)
					o.ObserveSendSyscall(60)
					o.ObserveSendBatch(150)
				}
			default:
				for j := 0; j < n; j++ {
					o.ObserveScheduleWait(25)
					o.ObserveSchedule(95)
				}
			}
		}(i)
	}

	b.ResetTimer()
	begin := time.Now()
	close(start)
	wg.Wait()
	elapsed := time.Since(begin)
	b.StopTimer()

	// Override the built-in ns/op so it is elapsed wall time per total unit
	// across all 33 workers, not per worker goroutine.
	b.ReportMetric(float64(elapsed.Nanoseconds())/float64(b.N), "ns/op")
}

type wantHist struct {
	count uint64
	sum   uint64
	max   uint64
}

func checkWantHist(t *testing.T, name string, got Histogram, want wantHist) {
	t.Helper()
	if got.Count != want.count || got.Sum != want.sum || got.Max != want.max {
		t.Errorf("%s Count/Sum/Max = %d/%d/%d, want %d/%d/%d",
			name, got.Count, got.Sum, got.Max, want.count, want.sum, want.max)
	}
}

// TestObserverConcurrentMerge records known samples from multiple Observer
// handles while the tick and publication loop runs, then checks that the
// published histograms contain every sample exactly once.
func TestObserverConcurrentMerge(t *testing.T) {
	const (
		readers    = 4
		writers    = 4
		schedulers = 2
		iters      = 1500

		readSys   = uint64(120)
		readProc  = uint64(80)
		queueAge  = uint64(450)
		sendSys   = uint64(60)
		sendBatch = uint64(150)
		schedWait = uint64(25)
		schedPass = uint64(95)

		readSysMax   = uint64(4321)
		readProcMax  = uint64(3210)
		queueAgeMax  = uint64(5432)
		sendSysMax   = uint64(654)
		sendBatchMax = uint64(987)
		schedWaitMax = uint64(876)
		schedPassMax = uint64(765)
	)

	r := New(true)
	stopTick := make(chan struct{})
	tickDone := make(chan struct{})
	go func() {
		defer close(tickDone)
		for i := 1; ; i++ {
			select {
			case <-stopTick:
				return
			default:
			}
			r.BeginTick(time.Now())
			r.Mark(PhaseMovement)
			r.Mark(PhaseSnapshot)
			r.EndTick()
			if i%8 == 0 {
				r.publish()
			}
		}
	}()

	const total = readers + writers + schedulers
	handles := make([]*Observer, total)
	for i := range handles {
		handles[i] = r.Observer()
		if handles[i] == nil {
			t.Fatal("Observer() = nil for enabled recorder")
		}
	}

	start := make(chan struct{})
	var wg sync.WaitGroup
	run := func(o *Observer, fn func(*Observer)) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			fn(o)
		}()
	}

	w := 0
	for i := 0; i < readers; i++ {
		idx := w
		w++
		run(handles[idx], func(o *Observer) {
			for j := 0; j < iters; j++ {
				o.ObserveReadSyscall(readSys)
				o.ObserveReadProcess(readProc)
			}
			if idx == 0 {
				o.ObserveReadSyscall(readSysMax)
				o.ObserveReadProcess(readProcMax)
			}
		})
	}
	for i := 0; i < writers; i++ {
		idx := w
		w++
		run(handles[idx], func(o *Observer) {
			for j := 0; j < iters; j++ {
				o.ObserveQueueAge(queueAge)
				o.ObserveSendSyscall(sendSys)
				o.ObserveSendBatch(sendBatch)
			}
			if idx == readers {
				o.ObserveQueueAge(queueAgeMax)
				o.ObserveSendSyscall(sendSysMax)
				o.ObserveSendBatch(sendBatchMax)
			}
		})
	}
	for i := 0; i < schedulers; i++ {
		idx := w
		w++
		run(handles[idx], func(o *Observer) {
			for j := 0; j < iters; j++ {
				o.ObserveScheduleWait(schedWait)
				o.ObserveSchedule(schedPass)
			}
			if idx == readers+writers {
				o.ObserveScheduleWait(schedWaitMax)
				o.ObserveSchedule(schedPassMax)
			}
		})
	}

	close(start)
	wg.Wait()
	close(stopTick)
	<-tickDone
	r.publish()

	snap := r.Latest()
	readN := uint64(readers * iters)
	writeN := uint64(writers * iters)
	schedN := uint64(schedulers * iters)

	checkWantHist(t, "ReadSyscall", snap.ReadSyscall, wantHist{
		count: readN + 1,
		sum:   readN*readSys + readSysMax,
		max:   readSysMax,
	})
	checkWantHist(t, "ReadProcess", snap.ReadProcess, wantHist{
		count: readN + 1,
		sum:   readN*readProc + readProcMax,
		max:   readProcMax,
	})
	checkWantHist(t, "QueueAge", snap.QueueAge, wantHist{
		count: writeN + 1,
		sum:   writeN*queueAge + queueAgeMax,
		max:   queueAgeMax,
	})
	checkWantHist(t, "SendSyscall", snap.SendSyscall, wantHist{
		count: writeN + 1,
		sum:   writeN*sendSys + sendSysMax,
		max:   sendSysMax,
	})
	checkWantHist(t, "SendBatch", snap.SendBatch, wantHist{
		count: writeN + 1,
		sum:   writeN*sendBatch + sendBatchMax,
		max:   sendBatchMax,
	})
	checkWantHist(t, "ScheduleWait", snap.ScheduleWait, wantHist{
		count: schedN + 1,
		sum:   schedN*schedWait + schedWaitMax,
		max:   schedWaitMax,
	})
	checkWantHist(t, "Schedule", snap.Schedule, wantHist{
		count: schedN + 1,
		sum:   schedN*schedPass + schedPassMax,
		max:   schedPassMax,
	})
}

func TestObserverNilAndDisabled(t *testing.T) {
	if got := New(false).Observer(); got != nil {
		t.Fatalf("disabled Observer() = %v, want nil", got)
	}
	var nilRec *Recorder
	if got := nilRec.Observer(); got != nil {
		t.Fatalf("nil Recorder.Observer() = %v, want nil", got)
	}

	var nilObs *Observer
	nilObs.ObserveScheduleWait(1)
	nilObs.ObserveSchedule(2)
	nilObs.ObserveQueueAge(3)
	nilObs.ObserveSendSyscall(4)
	nilObs.ObserveSendBatch(5)
	nilObs.ObserveReadSyscall(6)
	nilObs.ObserveReadProcess(7)

	// A zero-value Observer has no recorder and must also be a no-op.
	var zero Observer
	zero.ObserveScheduleWait(1)
	zero.ObserveSchedule(2)
	zero.ObserveQueueAge(3)
	zero.ObserveSendSyscall(4)
	zero.ObserveSendBatch(5)
	zero.ObserveReadSyscall(6)
	zero.ObserveReadProcess(7)
}

// TestObserverPublishAndLegacyDefault checks that publish sums separate
// Observer handles and that the legacy Recorder.Observe* methods publish
// through the registered default observer.
func TestObserverPublishAndLegacyDefault(t *testing.T) {
	r := New(true)
	o1 := r.Observer()
	o2 := r.Observer()
	if o1 == nil || o2 == nil {
		t.Fatal("Observer() = nil for enabled recorder")
	}
	if o1 == o2 {
		t.Fatal("Observer() returned the same handle twice")
	}

	o1.ObserveReadSyscall(100)
	o1.ObserveReadSyscall(400)
	o2.ObserveReadSyscall(300)
	r.ObserveReadSyscall(500) // legacy default observer

	r.ObserveSendBatch(250)
	o2.ObserveSendBatch(50)

	r.publish()
	snap := r.Latest()
	checkWantHist(t, "ReadSyscall", snap.ReadSyscall, wantHist{
		count: 4,
		sum:   100 + 400 + 300 + 500,
		max:   500,
	})
	checkWantHist(t, "SendBatch", snap.SendBatch, wantHist{
		count: 2,
		sum:   300,
		max:   250,
	})
	var readBuckets uint64
	for _, n := range snap.ReadSyscall.Buckets {
		readBuckets += n
	}
	if readBuckets != 4 {
		t.Fatalf("ReadSyscall bucket total = %d, want 4", readBuckets)
	}

	// Legacy methods alone must still publish through defaultObs.
	r2 := New(true)
	r2.ObserveSchedule(70)
	r2.ObserveQueueAge(90)
	r2.publish()
	snap2 := r2.Latest()
	checkWantHist(t, "Schedule", snap2.Schedule, wantHist{count: 1, sum: 70, max: 70})
	checkWantHist(t, "QueueAge", snap2.QueueAge, wantHist{count: 1, sum: 90, max: 90})
}
