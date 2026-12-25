// Package main is a decoder for Songseal format v4, written from
// SPECIFICATION.md alone. README.md records who wrote it, what its author had
// seen, and every point where the specification had to be interpreted. Comments
// marked "A1", "A2" and so on refer to that list.
//
// It uses only the Go standard library and shares no code with the app.
package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/pbkdf2"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"unicode/utf8"
)

const (
	saltBytes     = 16
	saltBits      = saltBytes * 8
	ivBytes       = 12
	tagBytes      = 16
	innerMeta     = 6
	wirePrefix    = 4
	embedOverhead = wirePrefix + ivBytes + innerMeta + tagBytes // 38, section 5.1
	iterations    = 600_000
	formatVersion = 0x04
	lsbDepth      = 0x01
	maxSamples    = 158_760_000 // section 4
	minSamples    = saltBits + embedOverhead*8
)

// The four ways a decode can fail. Everything a wrong password could also cause
// is ErrNotAuthentic, so the caller learns nothing more from it.
var (
	ErrWAV          = errors.New("BAD_WAV")
	ErrCapacity     = errors.New("CAPACITY")
	ErrNotAuthentic = errors.New("NOT_AUTHENTIC")
	ErrInvalid      = errors.New("INVALID") // authenticated, but the contents break the specification
)

// Trace holds the intermediate values, for known-answer tests.
type Trace struct {
	SaltPositions    []uint32
	PayloadPositions []uint32
	Salt             []byte
	Wire             []byte
	Inner            []byte
}

// drbg is the SHA-256 counter generator of section 5.9: block i is
// SHA256(seed || i as uint32 BE), read as eight big-endian 32-bit values.
type drbg struct {
	input [36]byte
	next  uint32
	block [32]byte
	used  int
}

func newDRBG(seed [32]byte) *drbg {
	d := &drbg{used: 32}
	copy(d.input[:], seed[:])
	return d
}

func (d *drbg) uint32() uint32 {
	if d.used == 32 {
		binary.BigEndian.PutUint32(d.input[32:], d.next)
		d.next++
		d.block = sha256.Sum256(d.input[:])
		d.used = 0
	}
	v := binary.BigEndian.Uint32(d.block[d.used:])
	d.used += 4
	return v
}

// scatter yields distinct sample positions in the order bits are stored.
type scatter struct {
	n     uint32
	limit uint64 // values at or above this would bias the result and are redrawn
	taken []uint64
	rng   *drbg
}

func newScatter(n uint32, seed [32]byte, taken []uint64) *scatter {
	return &scatter{n: n, limit: (1 << 32) / uint64(n) * uint64(n), taken: taken, rng: newDRBG(seed)}
}

// position returns the next unused index. Callers never ask for more positions
// than are free, so it always ends. A3: there is no draw budget or linear scan.
func (s *scatter) position() uint32 {
	for {
		v := s.rng.uint32()
		if uint64(v) >= s.limit {
			continue
		}
		i := v % s.n
		if s.taken[i/64]&(1<<(i%64)) == 0 {
			s.taken[i/64] |= 1 << (i % 64)
			return i
		}
	}
}

// read collects count bytes of LSBs, most significant bit first (section 1).
func (s *scatter) read(samples []int16, count int, positions *[]uint32) []byte {
	out := make([]byte, count)
	for k := 0; k < count*8; k++ {
		i := s.position()
		if positions != nil {
			*positions = append(*positions, i)
		}
		out[k/8] = out[k/8]<<1 | byte(samples[i]&1)
	}
	return out
}

func domainSeed(label string, key []byte) [32]byte {
	return sha256.Sum256(append([]byte(label), key...))
}

func saltSeed(sampleCount uint32) [32]byte {
	return domainSeed("songseal.salt.v4", binary.LittleEndian.AppendUint32(nil, sampleCount))
}

// deriveKeys is section 3.1. A9: the password is used as given, not normalized.
func deriveKeys(password string, salt []byte) (cipher.AEAD, []byte, error) {
	prk, err := pbkdf2.Key(sha256.New, password, salt, iterations, 64)
	if err != nil {
		return nil, nil, err
	}
	block, err := aes.NewCipher(prk[:32])
	if err != nil {
		return nil, nil, err
	}
	aead, err := cipher.NewGCM(block)
	return aead, prk[32:], err
}

// Decode returns the message bytes hidden in interleaved 16-bit samples.
func Decode(samples []int16, password string, trace *Trace) ([]byte, error) {
	if len(samples) > maxSamples {
		return nil, fmt.Errorf("%w: more than %d samples", ErrCapacity, maxSamples)
	}
	if len(samples) < minSamples {
		return nil, fmt.Errorf("%w: fewer than %d samples", ErrCapacity, minSamples)
	}
	if trace == nil {
		trace = &Trace{}
	}
	n := uint32(len(samples))
	taken := make([]uint64, n/64+1)

	salt := newScatter(n, saltSeed(n), taken).read(samples, saltBytes, &trace.SaltPositions)
	trace.Salt = salt
	aead, stegoKey, err := deriveKeys(password, salt)
	if err != nil {
		return nil, err
	}

	// A1: payload positions skip the salt positions, which "taken" already holds.
	// A2: the length is read first, and the body continues the same sequence.
	payload := newScatter(n, domainSeed("songseal.payload.v4", stegoKey), taken)
	prefix := payload.read(samples, wirePrefix, &trace.PayloadPositions)
	bodyLength := uint64(binary.LittleEndian.Uint32(prefix))
	maxPayload := uint64(n-saltBits) / 8

	// A4: any impossible length counts as a failed authentication.
	if bodyLength < embedOverhead-wirePrefix || bodyLength > maxPayload-wirePrefix {
		return nil, fmt.Errorf("%w: impossible length", ErrNotAuthentic)
	}
	body := payload.read(samples, int(bodyLength), &trace.PayloadPositions)
	trace.Wire = append(prefix, body...)

	inner, err := aead.Open(nil, body[:ivBytes], body[ivBytes:], nil)
	if err != nil {
		return nil, ErrNotAuthentic
	}
	trace.Inner = inner
	return parseInner(inner)
}

// parseInner is section 5.2, with every field checked (A5 to A8).
func parseInner(inner []byte) ([]byte, error) {
	switch {
	case inner[0] != formatVersion:
		return nil, fmt.Errorf("%w: version byte is %d", ErrInvalid, inner[0])
	case inner[1] != lsbDepth:
		return nil, fmt.Errorf("%w: LSB depth is %d", ErrInvalid, inner[1])
	case uint64(binary.LittleEndian.Uint32(inner[2:])) != uint64(len(inner)-innerMeta):
		return nil, fmt.Errorf("%w: message length does not match", ErrInvalid)
	case !utf8.Valid(inner[innerMeta:]):
		return nil, fmt.Errorf("%w: message is not UTF-8", ErrInvalid)
	}
	return inner[innerMeta:], nil
}
