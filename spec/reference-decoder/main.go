package main

import (
	"fmt"
	"io"
	"os"
	"strings"
)

// Usage: printf '%s' 'the password' | go run . song.wav
//
// The password comes from standard input so that it does not show in the process
// list. One line ending at the very end is dropped.
func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: go run . FILE.wav   (password on standard input)")
		os.Exit(2)
	}
	file, err := os.ReadFile(os.Args[1])
	fail(err)
	input, err := io.ReadAll(os.Stdin)
	fail(err)
	password := strings.TrimSuffix(strings.TrimSuffix(string(input), "\n"), "\r")
	samples, err := ParseWAV(file)
	fail(err)
	message, err := Decode(samples, password, nil)
	fail(err)
	os.Stdout.Write(message)
}

func fail(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
