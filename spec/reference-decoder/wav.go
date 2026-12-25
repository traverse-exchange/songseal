package main

import (
	"encoding/binary"
	"fmt"
)

// ParseWAV reads the 16-bit PCM files of section 2. A10: other chunks may appear
// anywhere and are skipped; WAVE_FORMAT_EXTENSIBLE is refused because the
// specification allows only format code 1.
func ParseWAV(file []byte) ([]int16, error) {
	bad := func(why string) ([]int16, error) { return nil, fmt.Errorf("%w: %s", ErrWAV, why) }
	if len(file) < 12 || string(file[:4]) != "RIFF" || string(file[8:12]) != "WAVE" {
		return bad("not a RIFF WAVE file")
	}
	channels := 0
	for at := 12; at+8 <= len(file); {
		id := string(file[at : at+4])
		size := uint64(binary.LittleEndian.Uint32(file[at+4:]))
		at += 8
		if size > uint64(len(file)-at) {
			return bad("a chunk runs past the end of the file")
		}
		chunk := file[at : at+int(size)]
		switch id {
		case "fmt ":
			if len(chunk) < 16 {
				return bad("short fmt chunk")
			}
			format, bits := binary.LittleEndian.Uint16(chunk), binary.LittleEndian.Uint16(chunk[14:])
			channels = int(binary.LittleEndian.Uint16(chunk[2:]))
			if format != 1 || bits != 16 {
				return bad("not 16-bit PCM")
			}
			if channels < 1 || channels > 8 {
				return bad("channel count is not 1 to 8")
			}
		case "data":
			if channels == 0 {
				return bad("no fmt chunk before the data")
			}
			if len(chunk)%(2*channels) != 0 {
				return bad("the data ends partway through a frame")
			}
			samples := make([]int16, len(chunk)/2)
			for i := range samples {
				samples[i] = int16(binary.LittleEndian.Uint16(chunk[2*i:]))
			}
			return samples, nil
		}
		at += int(size + size%2)
	}
	return bad("no data chunk")
}
