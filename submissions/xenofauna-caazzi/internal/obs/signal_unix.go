//go:build unix

package obs

import (
	"io"
	"os"
	"os/signal"
	"sync"
	"syscall"
)

// InstallSignalDump writes a JSON dump to w on every SIGUSR1. The returned stop
// is idempotent. A nil or disabled recorder returns a no-op stop.
func InstallSignalDump(r *Recorder, w io.Writer) (stop func()) {
	if r == nil || !r.enabled || w == nil {
		return func() {}
	}

	ch := make(chan os.Signal, 1)
	signal.Notify(ch, syscall.SIGUSR1)

	stopCh := make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			select {
			case <-ch:
				_ = r.DumpJSON(w)
			case <-stopCh:
				return
			}
		}
	}()

	var once sync.Once
	return func() {
		once.Do(func() {
			signal.Stop(ch)
			close(stopCh)
			<-done
		})
	}
}
