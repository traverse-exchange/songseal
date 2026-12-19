import { floatToInt16, type PcmAudio } from "./wav";

function midiToFreq(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

function envelope(t: number, duration: number): number {
  const attack = 0.03;
  const release = 0.45;
  if (t < 0 || t > duration) return 0;
  if (t < attack) return t / attack;
  if (t > duration - release) return Math.max(0, (duration - t) / release);
  const decay = Math.exp(-(t - attack) * 0.55);
  return 0.28 + 0.72 * decay;
}

function tone(freq: number, t: number): number {
  const fundamental = Math.sin(2 * Math.PI * freq * t);
  const second = 0.28 * Math.sin(2 * Math.PI * freq * 2 * t);
  const third = 0.08 * Math.sin(2 * Math.PI * freq * 3 * t);
  return fundamental + second + third;
}

export function synthesizeDemoTrack(): PcmAudio {
  const sampleRate = 44100;
  const channels = 2;
  const chordDuration = 1.6;
  const chords = [
    [48, 52, 55, 59],
    [45, 48, 52, 55],
    [41, 45, 48, 52],
    [43, 47, 50, 55],
  ];
  const melody = [76, 74, 72, 67, 69, 72, 74, 76];
  const loops = 2;
  const duration = chordDuration * chords.length * loops;
  const frameCount = Math.floor(sampleRate * duration);
  const left = new Float32Array(frameCount);
  const right = new Float32Array(frameCount);

  for (let frame = 0; frame < frameCount; frame++) {
    const t = frame / sampleRate;
    const chordIndex = Math.floor(t / chordDuration) % chords.length;
    const chordTime = t % chordDuration;
    const chord = chords[chordIndex]!;
    let padL = 0;
    let padR = 0;

    for (let n = 0; n < chord.length; n++) {
      const freq = midiToFreq(chord[n]!);
      const amp = envelope(chordTime, chordDuration) * (n === 0 ? 0.16 : 0.11);
      const sample = tone(freq, t) * amp;
      const pan = n % 2 === 0 ? 0.38 : 0.62;
      padL += sample * (1 - pan);
      padR += sample * pan;
    }

    const bassFreq = midiToFreq(chord[0]! - 12);
    const bass = Math.sin(2 * Math.PI * bassFreq * t) * envelope(chordTime, chordDuration) * 0.18;

    const melodyIndex = Math.floor(t / (chordDuration / 2)) % melody.length;
    const melodyTime = t % (chordDuration / 2);
    const melodyFreq = midiToFreq(melody[melodyIndex]!);
    const melodySample =
      tone(melodyFreq, t) * envelope(melodyTime, chordDuration / 2) * 0.09;

    left[frame] = padL + bass * 0.55 + melodySample * 0.35;
    right[frame] = padR + bass * 0.45 + melodySample * 0.7;
  }

  let peak = 0.0001;
  for (let i = 0; i < frameCount; i++) {
    peak = Math.max(peak, Math.abs(left[i]!), Math.abs(right[i]!));
  }
  const gain = 0.72 / peak;
  const samples = new Int16Array(frameCount * channels);
  for (let i = 0; i < frameCount; i++) {
    samples[i * 2] = floatToInt16(left[i]! * gain);
    samples[i * 2 + 1] = floatToInt16(right[i]! * gain);
  }

  return { sampleRate, channels, samples };
}
