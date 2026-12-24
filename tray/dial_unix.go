//go:build !windows

package main

import (
	"net"
	"time"
)

func dial(address string) (net.Conn, error) {
	return net.DialTimeout("unix", address, 5*time.Second)
}
