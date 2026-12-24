package main

import (
	"bytes"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"os"
	"slices"
	"testing"
)

// The cases below are written to ../v4-conformance.json, which the app is also
// tested against (tests/v4-conformance.test.ts). To rebuild it:
//
//	go test -run TestConformance -update .
var update = flag.Bool("update", false, "rewrite ../v4-conformance.json")

const conformanceFile = "../v4-conformance.json"

// Case is one file and what must happen when it is opened. Expected values are
// written by hand below, never copied from a decoder's output. The known answer is
// different: it is this decoder's own trace of the first case.
type Case struct {
	Name     string `json:"name"`
	Password string `json:"password"`
	// Message is the hex of the UTF-8 message; Error is set instead when the file must be refused.
	Message *string `json:"messageHex,omitempty"`
	Error   string  `json:"error,omitempty"`
	// AppMessage and AppError are set only where the app is known to do something else.
	AppMessage *string `json:"appMessageHex,omitempty"`
	AppError   string  `json:"appError,omitempty"`
	Note       string  `json:"note,omitempty"`
	WAV        []byte  `json:"wavBase64"`
	// Resealable cases must come out of the app's own encoder byte for byte.
	Resealable bool `json:"resealable,omitempty"`
	// Decrypts says whether the stored length must let the decoder try to decrypt.
	Decrypts *bool `json:"decrypts,omitempty"`
}

type KnownAnswer struct {
	Case             string   `json:"case"`
	SampleCount      int      `json:"sampleCount"`
	Salt             string   `json:"saltHex"`
	IV               string   `json:"ivHex"`
	Inner            string   `json:"innerPlaintextHex"`
	Wire             string   `json:"wireHex"`
	SaltPositions    []uint32 `json:"saltPositions"`
	PayloadPositions []uint32 `json:"payloadPositions"`
}

type Conformance struct {
	Format      string      `json:"format"`
	About       string      `json:"about"`
	Carrier     string      `json:"carrier"`
	KnownAnswer KnownAnswer `json:"knownAnswer"`
	Cases       []Case      `json:"cases"`
}

var (
	testSalt = []byte{0, 7, 14, 21, 28, 35, 42, 49, 56, 63, 70, 77, 84, 91, 98, 105}
	testIV   = []byte{255, 254, 253, 252, 251, 250, 249, 248, 247, 246, 245, 244}
)

// carrier is the unsealed audio of every case, from integers only so that any
// language can rebuild it.
func carrier(n int) []int16 {
	samples := make([]int16, n)
	s := int32(20261224)
	for i := range samples {
		s = s*1103515245 + 12345
		samples[i] = int16(s >> 18)
	}
	return samples
}

func inner(message string) []byte { return innerWith(4, 1, uint32(len(message)), message) }

func innerWith(version, depth byte, length uint32, message string) []byte {
	return append(binary.LittleEndian.AppendUint32([]byte{version, depth}, length), message...)
}

// seal writes any inner plaintext, valid or not. A length of -1 stores the true
// body length.
func seal(samples []int16, password string, plaintext, aad []byte, length int64) []int16 {
	out := slices.Clone(samples)
	n := uint32(len(out))
	aead, stegoKey, err := deriveKeys(password, testSalt)
	if err != nil {
		panic(err)
	}
	body := aead.Seal(slices.Clone(testIV), testIV, plaintext, aad)
	if length < 0 {
		length = int64(len(body))
	}
	wire := append(binary.LittleEndian.AppendUint32(nil, uint32(length)), body...)
	taken := make([]uint64, n/64+1)
	write := func(s *scatter, data []byte) {
		for k := 0; k < len(data)*8; k++ {
			i := s.position()
			out[i] = out[i]&^1 | int16(data[k/8]>>(7-k%8)&1)
		}
	}
	write(newScatter(n, saltSeed(n), taken), testSalt)
	write(newScatter(n, domainSeed("songseal.payload.v4", stegoKey), taken), wire)
	return out
}

func chunk(id string, data []byte) []byte {
	out := append(binary.LittleEndian.AppendUint32([]byte(id), uint32(len(data))), data...)
	if len(data)%2 == 1 {
		out = append(out, 0)
	}
	return out
}

func fmtChunk(format, channels, bits uint16) []byte {
	b := binary.LittleEndian.AppendUint16(nil, format)
	b = binary.LittleEndian.AppendUint16(b, channels)
	b = binary.LittleEndian.AppendUint32(b, 44100)
	b = binary.LittleEndian.AppendUint32(b, 44100*uint32(channels)*uint32(bits)/8)
	b = binary.LittleEndian.AppendUint16(b, channels*bits/8)
	return binary.LittleEndian.AppendUint16(b, bits)
}

func pcm(samples []int16) []byte {
	var b []byte
	for _, s := range samples {
		b = binary.LittleEndian.AppendUint16(b, uint16(s))
	}
	return b
}

func riff(chunks ...[]byte) []byte {
	body := append([]byte("WAVE"), bytes.Join(chunks, nil)...)
	return append(binary.LittleEndian.AppendUint32([]byte("RIFF"), uint32(len(body))), body...)
}

func wav(channels uint16, samples []int16) []byte {
	return riff(chunk("fmt ", fmtChunk(1, channels, 16)), chunk("data", pcm(samples)))
}

func cases(t *testing.T) []Case {
	const pw, msg = "conformance", "Songseal v4 conformance"
	hexOf := func(s string) *string { h := hex.EncodeToString([]byte(s)); return &h }
	var all []Case
	add := func(c Case) { all = append(all, c) }
	opens := func(name, password, message string, channels uint16, n int) {
		add(Case{Name: name, Password: password, Message: hexOf(message), Resealable: message != "",
			WAV: wav(channels, seal(carrier(n), password, inner(message), nil, -1))})
	}

	// Files that open.
	opens("plain", pw, msg, 1, 3000)
	opens("stereo, power-of-two sample count", pw, msg, 2, 4096)
	opens("six channels", pw, msg, 6, 3000)
	opens("eight channels", pw, msg, 8, 3000)
	opens("Unicode password and message", "pässwörd 🔑", "Ünïcode 音楽 🎵 مرحبا\x00\r\n\ttail ", 2, 3000)
	opens("shortest song, empty message", pw, "", 1, minSamples)
	opens("message fills every sample", pw, "exactly full song!", 1, minSamples+18*8)
	opens("message fills the song, seven samples over", pw, "exactly full song!", 1, minSamples+18*8+7)
	opens("message starts with a byte order mark", pw, "\ufeffhello", 1, 3000)

	base := seal(carrier(3000), pw, inner(msg), nil, -1)
	trace := &Trace{}
	if _, err := Decode(base, pw, trace); err != nil {
		t.Fatal(err)
	}
	flip := func(i uint32) []int16 { s := slices.Clone(base); s[i] ^= 1; return s }
	used := map[uint32]bool{}
	for _, i := range slices.Concat(trace.SaltPositions, trace.PayloadPositions) {
		used[i] = true
	}
	unused := uint32(0)
	for used[unused] {
		unused++
	}
	upper := slices.Clone(base)
	for i := range upper {
		upper[i] ^= 0x10
	}
	good := func(name, note string, file []byte) {
		add(Case{Name: name, Password: pw, Message: hexOf(msg), Note: note, WAV: file})
	}
	format := chunk("fmt ", fmtChunk(1, 1, 16))
	good("unused sample changed", "Only the message is authenticated, not the recording.", wav(1, flip(unused)))
	good("every sample changed above the lowest bit", "Only the message is authenticated, not the recording.", wav(1, upper))
	good("extra chunks, one of odd size", "", riff(chunk("JUNK", make([]byte, 28)), format, chunk("LIST", []byte("INFOx")), chunk("data", pcm(base)), chunk("id3 ", []byte("abc"))))

	// Files that must be refused as wrong password, damaged, or not Songseal.
	refuse := func(name, password string, samples []int16) {
		add(Case{Name: name, Password: password, Error: "NOT_AUTHENTIC", WAV: wav(1, samples)})
	}
	refuse("wrong password", "Conformance", base)
	refuse("password with a trailing space", pw+" ", base)
	refuse("never sealed", pw, carrier(3000))
	const forms = "The app also tries the composed and decomposed forms. This decoder uses the password only as typed."
	for _, c := range [][3]string{
		{"sealed composed, typed decomposed", "caf\u00e9", "cafe\u0301"},
		{"sealed decomposed, typed composed", "cafe\u0301", "caf\u00e9"},
	} {
		add(Case{Name: "accented password " + c[0], Password: c[2], Error: "NOT_AUTHENTIC", AppMessage: hexOf(msg), Note: forms,
			WAV: wav(1, seal(carrier(3000), c[1], inner(msg), nil, -1))})
	}
	refuse("wrong accented password", "caf\u00e9", base)
	refuse("salt bit flipped", pw, flip(trace.SaltPositions[0]))
	refuse("length bit flipped", pw, flip(trace.PayloadPositions[0]))
	refuse("IV bit flipped", pw, flip(trace.PayloadPositions[32]))
	refuse("ciphertext bit flipped", pw, flip(trace.PayloadPositions[16*8]))
	refuse("last tag bit flipped", pw, flip(trace.PayloadPositions[len(trace.PayloadPositions)-1]))
	refuse("first sample removed", pw, base[1:])
	refuse("last sample removed", pw, base[:len(base)-1])
	refuse("additional authenticated data", pw, seal(carrier(3000), pw, inner(msg), []byte("x"), -1))
	maxBody := int64(3000-saltBits)/8 - wirePrefix
	for _, l := range []struct {
		name     string
		v        int64
		decrypts bool
	}{{"zero", 0, false}, {"one below the minimum", 33, false}, {"the minimum", 34, true}, {"largest that fits", maxBody, true},
		{"one above the maximum", maxBody + 1, false}, {"all ones", 0xffffffff, false}} {
		refuse("stored length: "+l.name, pw, seal(carrier(3000), pw, inner(msg), nil, l.v))
		all[len(all)-1].Decrypts = &l.decrypts
	}
	add(Case{Name: "one sample too short", Password: pw, Error: "CAPACITY", WAV: wav(1, carrier(minSamples-1))})

	// Files that authenticate but whose contents break the specification. Only
	// someone who has the password can make one.
	invalid := func(name, note string, plaintext []byte, app *string) {
		c := Case{Name: name, Password: pw, Error: "INVALID", Note: note, WAV: wav(1, seal(carrier(3000), pw, plaintext, nil, -1))}
		if app != nil {
			c.AppMessage = app
		} else {
			c.AppError = "NOT_AUTHENTIC"
		}
		add(c)
	}
	const sameError = "The app refuses it too, but reports a wrong password."
	invalid("inner version 3", sameError, innerWith(3, 1, uint32(len(msg)), msg), nil)
	invalid("LSB depth 2", sameError, innerWith(4, 2, uint32(len(msg)), msg), nil)
	invalid("message length one too long", sameError, innerWith(4, 1, uint32(len(msg)+1), msg), nil)
	invalid("message length all ones", sameError, innerWith(4, 1, 0xffffffff, msg), nil)
	invalid("message length one too short", "The app shows the message without its last byte.", innerWith(4, 1, uint32(len(msg)-1), msg), hexOf(msg[:len(msg)-1]))
	invalid("message is not UTF-8", "The app shows a replacement character.", inner("a\xffb"), hexOf("a\ufffdb"))

	// WAV files.
	badWAV := func(name, note string, file []byte, appOpens bool) {
		c := Case{Name: name, Password: pw, Error: "BAD_WAV", Note: note, WAV: file}
		if appOpens {
			c.AppMessage = hexOf(msg)
		}
		add(c)
	}
	const wider = "The app accepts more WAV files than section 2 requires."
	data := chunk("data", pcm(base))
	open := chunk("data", pcm(base))
	binary.LittleEndian.PutUint32(open[4:], 0xffffffff)
	deep := make([]byte, 0, 3*len(base))
	for _, s := range base {
		deep = append(deep, 0, byte(s), byte(uint16(s)>>8))
	}
	extensible := slices.Concat(fmtChunk(0xfffe, 1, 16), []byte{22, 0, 16, 0, 4, 0, 0, 0, 1, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113})
	badWAV("extensible header", wider, riff(chunk("fmt ", extensible), data), true)
	badWAV("data size left open by a streaming writer", wider, riff(format, open), true)
	badWAV("odd byte after the last sample", wider, riff(format, chunk("data", append(pcm(base), 0))), true)
	badWAV("data before the format", wider, riff(data, format), true)
	badWAV("24-bit copy", wider, riff(chunk("fmt ", fmtChunk(1, 1, 24)), chunk("data", deep)), true)
	badWAV("nine channels", "", riff(chunk("fmt ", fmtChunk(1, 9, 16)), data), false)
	badWAV("no channels", "", riff(chunk("fmt ", fmtChunk(1, 0, 16)), data), false)
	badWAV("no data", "", riff(format, chunk("JUNK", make([]byte, 28))), false)
	badWAV("no format", "", riff(data), false)
	badWAV("format cut short", "", riff(chunk("fmt ", fmtChunk(1, 1, 16)[:14]), data), false)
	badWAV("not RIFF", "", append([]byte("RIFX"), wav(1, base)[4:]...), false)
	return all
}

func TestConformance(t *testing.T) {
	all := cases(t)
	first, trace := all[0], &Trace{}
	samples, err := ParseWAV(first.WAV)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Decode(samples, first.Password, trace); err != nil {
		t.Fatal(err)
	}
	built, err := json.MarshalIndent(Conformance{
		Format:  "songseal-v4-conformance",
		About:   "Built by spec/reference-decoder/conformance_test.go. Each case is a WAV file and what must happen when it is opened.",
		Carrier: "s = 20261224; per sample: s = int32(s * 1103515245 + 12345); sample = s >> 18",
		KnownAnswer: KnownAnswer{first.Name, len(samples), hex.EncodeToString(testSalt), hex.EncodeToString(testIV),
			hex.EncodeToString(trace.Inner), hex.EncodeToString(trace.Wire), trace.SaltPositions, trace.PayloadPositions},
		Cases: all,
	}, "", " ")
	if err != nil {
		t.Fatal(err)
	}
	built = append(built, '\n')
	if *update {
		if err := os.WriteFile(conformanceFile, built, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	saved, err := os.ReadFile(conformanceFile)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(saved, built) {
		t.Error("v4-conformance.json is not what this file builds; run with -update and review the change")
	}

	var file Conformance
	if err := json.Unmarshal(saved, &file); err != nil {
		t.Fatal(err)
	}
	for _, c := range file.Cases {
		t.Run(c.Name, func(t *testing.T) { check(t, c) })
	}
}

func check(t *testing.T, c Case) {
	samples, err := ParseWAV(c.WAV)
	var message []byte
	if err == nil {
		trace := &Trace{}
		message, err = Decode(samples, c.Password, trace)
		if c.Decrypts != nil && (trace.Wire != nil) != *c.Decrypts {
			t.Errorf("tried to decrypt: %v, want %v", trace.Wire != nil, *c.Decrypts)
		}
	}
	if c.Message != nil {
		if err != nil || hex.EncodeToString(message) != *c.Message {
			t.Fatalf("got %x, %v; want %s", message, err, *c.Message)
		}
		return
	}
	want := map[string]error{"BAD_WAV": ErrWAV, "CAPACITY": ErrCapacity, "NOT_AUTHENTIC": ErrNotAuthentic, "INVALID": ErrInvalid}[c.Error]
	if want == nil || !errors.Is(err, want) || message != nil {
		t.Fatalf("got %q, %v; want %s", message, err, c.Error)
	}
}

// The app's own frozen file opens, and older formats are refused.
func TestFrozenFixtures(t *testing.T) {
	const password, want = "fixture-password-cross-format", "Songseal cross-format fixture plaintext"
	for _, v := range []string{"v1", "v2", "v3", "v4"} {
		file, err := os.ReadFile("../fixtures/" + v + "-regression.wav")
		if err != nil {
			t.Fatal(err)
		}
		samples, err := ParseWAV(file)
		if err != nil {
			t.Fatal(err)
		}
		message, err := Decode(samples, password, nil)
		if v == "v4" && (err != nil || string(message) != want) {
			t.Errorf("v4: got %q, %v", message, err)
		}
		if v != "v4" && !errors.Is(err, ErrNotAuthentic) {
			t.Errorf("%s: got %q, %v; want a refusal", v, message, err)
		}
	}
}

func TestTooLong(t *testing.T) {
	if _, err := Decode(make([]int16, maxSamples+1), "x", nil); !errors.Is(err, ErrCapacity) {
		t.Errorf("got %v", err)
	}
}
