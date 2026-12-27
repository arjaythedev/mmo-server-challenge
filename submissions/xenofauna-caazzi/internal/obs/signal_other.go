//go:build !unix

package obs

import "io"

// InstallSignalDump is a no-op on platforms without SIGUSR1.
func InstallSignalDump(r *Recorder, w io.Writer) (stop func()) {
	return func() {}
}
