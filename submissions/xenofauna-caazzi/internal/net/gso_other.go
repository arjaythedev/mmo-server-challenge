//go:build !linux || !amd64

package net

// gsoSupported is false outside the linux/amd64 production target.
func gsoSupported() bool { return false }

// gsoOOB has no control message when GSO is unsupported.
func gsoOOB() []byte { return nil }
