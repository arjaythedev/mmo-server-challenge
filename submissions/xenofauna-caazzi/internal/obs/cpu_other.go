//go:build !unix

package obs

func processCPUSeconds() float64 { return 0 }
