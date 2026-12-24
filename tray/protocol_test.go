package main

import (
	"strings"
	"testing"
)

func TestTheBackendAcceptsTheProofOfTheTray(t *testing.T) {
	// Computed with createHmac('sha256', 'secret-token').update('ui:' + 'ab'.repeat(32)) as in backend/protocol.js.
	const expected = "7e158312d28ccf40ef1650b54d32546478bc3d5b2d70467663e5dc0bec77c216"
	if got := proofOf("secret-token", "ui:"+strings.Repeat("ab", 32)); got != expected {
		t.Fatalf("proof %s", got)
	}
}
