//go:build unix

package obs

import "syscall"

func processCPUSeconds() float64 {
	var ru syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &ru); err != nil {
		return 0
	}
	sec := ru.Utime.Sec + ru.Stime.Sec
	usec := ru.Utime.Usec + ru.Stime.Usec
	return float64(sec) + float64(usec)/1e6
}
