#!/usr/bin/env bun
/**
 * Synthesize a harmonically locked 48 kHz IMAX stereo cinema score from project.json.
 * Every orchestral voice (pipe organ, brass BRAAAM, cello ostinato, felt piano, strings)
 * reads from one shared chord-block table so transitions never clash.
 *
 * Usage: bun compose_score.ts <project.json> <workDir>
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SR = 48000;

interface ChordDef { root: number; organ: number[]; strings: number[]; arp: number[]; }
interface ScoreBlock { t0: number; t1: number; chord: string; orgAmp: number; strAmp: number; stops: number; braaam?: number; }
interface ProjectConfig {
  duration: number;
  fadeOut?: number;
  shots: { t: number; id: string }[];
  score?: {
    ostinatoStart?: number;
    ostinatoEnd?: number;
    climaxStart?: number;
    dropStart?: number;
    revealStart?: number;
    blocks?: ScoreBlock[];
    openingPiano?: [number, number, number][];
    codaPiano?: [number, number, number, number][];
  };
}

const CHORDS: Record<string, ChordDef> = {
  Dm:    { root: 36.71, organ: [36.71, 73.42, 110.0, 146.83, 174.61, 220.0], strings: [587.33, 698.46, 880.0], arp: [146.83, 220.0, 293.66, 329.63, 349.23, 329.63, 293.66, 220.0] },
  Bb:    { root: 58.27, organ: [58.27, 116.54, 174.61, 233.08, 293.66],      strings: [587.33, 698.46, 932.33], arp: [116.54, 174.61, 233.08, 293.66, 349.23, 293.66, 233.08, 174.61] },
  C:     { root: 65.41, organ: [65.41, 130.81, 196.00, 261.63, 329.63],      strings: [523.25, 659.25, 783.99], arp: [130.81, 196.00, 261.63, 329.63, 392.00, 329.63, 261.63, 196.00] },
  Asus4: { root: 55.00, organ: [55.00, 110.0, 146.83, 164.81, 220.0, 293.66], strings: [587.33, 659.25, 880.0],  arp: [110.00, 164.81, 220.00, 293.66, 329.63, 293.66, 220.00, 164.81] },
  F:     { root: 43.65, organ: [43.65, 87.31, 130.81, 174.61, 220.0, 261.63], strings: [523.25, 698.46, 880.0],  arp: [174.61, 220.00, 261.63, 349.23, 392.00, 349.23, 261.63, 220.00] },
  Am:    { root: 55.00, organ: [55.00, 110.0, 164.81, 220.0, 261.63, 329.63], strings: [523.25, 659.25, 880.0],  arp: [110.00, 164.81, 220.00, 261.63, 329.63, 261.63, 220.00, 164.81] },
};

function makeRng(seed: number) {
  let s = seed | 0 || 1234567;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

function panGains(pan: number): [number, number] {
  const p = Math.max(-1, Math.min(1, pan));
  return [Math.sqrt(0.5 * (1 - p)), Math.sqrt(0.5 * (1 + p))];
}

function createSynth(nSamples: number) {
  const L = new Float32Array(nSamples);
  const R = new Float32Array(nSamples);

  function addPipeOrgan(t0: number, dur: number, freqs: number[], amp: number, attack = 0.8, release = 1.2, stops = 0.65, swell = 0.0) {
    const start = Math.round(t0 * SR), len = Math.round(dur * SR);
    const detunes = [0.9982, 1.0, 1.0021];
    const harmonics = [[1, 1.0], [2, 0.50 * stops], [3, 0.22 * stops], [4, 0.20 * stops * stops], [6, 0.08 * stops * stops]];
    const voiceAmp = amp / Math.sqrt(freqs.length);
    for (let fi = 0; fi < freqs.length; fi++) {
      const f0 = freqs[fi];
      const [lg, rg] = panGains(((fi % 2) * 2 - 1) * Math.min(0.6, 0.14 + 0.08 * fi));
      for (let i = 0; i < len; i++) {
        const idx = start + i;
        if (idx < 0 || idx >= nSamples) continue;
        const dt = i / SR, u = i / len;
        const env = Math.pow(attack > 0 ? Math.min(1, dt / attack) : 1, 1.3)
          * Math.pow(release > 0 ? Math.min(1, (dur - dt) / release) : 1, 1.4) * (1 + swell * u * u);
        const breathe = 1 + 0.04 * Math.sin(2 * Math.PI * 0.25 * dt + fi * 1.1);
        let s = 0;
        for (let d = 0; d < detunes.length; d++) {
          const w = 2 * Math.PI * f0 * detunes[d] * dt;
          for (let h = 0; h < harmonics.length; h++) s += harmonics[h][1] * Math.sin(w * harmonics[h][0]);
        }
        s = Math.tanh((s / detunes.length) * 0.85) * env * breathe * voiceAmp;
        L[idx] += s * lg; R[idx] += s * rg;
      }
    }
  }

  function addBrassBraaam(t0: number, dur: number, rootHz: number, amp = 0.40, bright = 1.0) {
    const start = Math.round(t0 * SR), len = Math.round(dur * SR);
    const notes = [rootHz, rootHz * 1.5, rootHz * 2.0, rootHz * 2.005, rootHz * 0.996, rootHz * 1.004];
    const phases = new Float64Array(notes.length);
    let lp1L = 0, lp2L = 0, lp1R = 0, lp2R = 0;
    for (let i = 0; i < len; i++) {
      const idx = start + i;
      if (idx < 0 || idx >= nSamples) continue;
      const dt = i / SR, u = i / len;
      const env = (1 - Math.exp(-dt * 20)) * Math.pow(Math.max(0, 1 - Math.max(0, (u - 0.58) / 0.42)), 1.6);
      const cutHz = (160 + (920 * bright) * Math.exp(-dt * 2.4) + 240 * Math.sin(dt * 2.6)) * (0.65 + 0.35 * env);
      const alpha = Math.min(0.62, (2 * Math.PI * cutHz) / (SR + 2 * Math.PI * cutHz));
      let rawL = 0, rawR = 0;
      for (let k = 0; k < notes.length; k++) {
        phases[k] = (phases[k] + notes[k] / SR) % 1;
        const saw = phases[k] * 2 - 1;
        const [lg, rg] = panGains(((k % 2) * 2 - 1) * 0.42);
        rawL += saw * lg; rawR += saw * rg;
      }
      rawL /= notes.length; rawR /= notes.length;
      lp1L += alpha * (rawL - lp1L); lp2L += alpha * (lp1L - lp2L);
      lp1R += alpha * (rawR - lp1R); lp2R += alpha * (lp1R - lp2R);
      const sub = Math.sin(2 * Math.PI * rootHz * dt) * 0.46;
      L[idx] += Math.tanh((lp2L * 2.3 + sub) * 1.2) * env * amp;
      R[idx] += Math.tanh((lp2R * 2.3 + sub) * 1.2) * env * amp;
    }
  }

  function addFeltPiano(t0: number, freq: number, dur = 2.6, amp = 0.24, pan = 0.0, bright = 0.45) {
    const start = Math.round(t0 * SR), len = Math.round(dur * SR);
    const [lg, rg] = panGains(pan);
    const rng = makeRng(Math.round(t0 * 10000 + freq));
    let hammerLp = 0;
    for (let i = 0; i < len; i++) {
      const idx = start + i;
      if (idx < 0 || idx >= nSamples) continue;
      const dt = i / SR;
      const env = (1 - Math.exp(-dt * 190)) * Math.exp(-dt * (1.75 / Math.max(0.4, dur * 0.55)));
      const w = 2 * Math.PI * freq * dt;
      const body = Math.sin(w)
        + 0.40 * bright * Math.sin(2.0005 * w) * Math.exp(-dt * 2.8)
        + 0.15 * bright * Math.sin(3.0018 * w) * Math.exp(-dt * 5.2)
        + 0.05 * bright * Math.sin(4.004 * w) * Math.exp(-dt * 8.0);
      let felt = 0;
      if (dt < 0.022) { hammerLp = hammerLp * 0.78 + rng() * 0.22; felt = hammerLp * Math.exp(-dt * 210) * 0.35; }
      const s = (body + felt) * env * amp;
      L[idx] += s * lg; R[idx] += s * rg;
    }
  }

  function addCelloPulse(t0: number, freq: number, amp = 0.16, pan = 0.0, bright = 0.5) {
    const start = Math.round(t0 * SR), len = Math.round(0.24 * SR);
    const [lg, rg] = panGains(pan);
    let ph1 = 0, ph2 = 0, lp = 0;
    for (let i = 0; i < len; i++) {
      const idx = start + i;
      if (idx < 0 || idx >= nSamples) continue;
      const dt = i / SR;
      const env = (1 - Math.exp(-dt * 220)) * Math.exp(-dt * 14.0);
      ph1 = (ph1 + freq / SR) % 1;
      ph2 = (ph2 + (freq * 1.0038) / SR) % 1;
      const raw = (ph1 * 2 - 1) * 0.55 + (ph2 * 2 - 1) * 0.45;
      const cut = 260 + 1800 * bright * Math.exp(-dt * 11);
      const alpha = Math.min(0.6, (2 * Math.PI * cut) / (SR + 2 * Math.PI * cut));
      lp += alpha * (raw - lp);
      const s = Math.tanh(lp * 1.75) * env * amp;
      L[idx] += s * lg; R[idx] += s * rg;
    }
  }

  function addClockTick(t0: number, amp = 0.22, pan = 0.0, high = true) {
    const start = Math.round(t0 * SR), len = Math.round(0.055 * SR);
    const [lg, rg] = panGains(pan);
    const rng = makeRng(Math.round(t0 * 50000));
    const f1 = high ? 3450 : 2580, f2 = high ? 5920 : 4180;
    let hp = 0;
    for (let i = 0; i < len; i++) {
      const idx = start + i;
      if (idx < 0 || idx >= nSamples) continue;
      const dt = i / SR, nz = rng();
      hp = nz - 0.65 * hp;
      const s = (Math.sin(2 * Math.PI * f1 * dt) * 0.65 + Math.sin(2 * Math.PI * f2 * dt) * 0.35 + hp * 0.45) * Math.exp(-dt * 185) * amp;
      L[idx] += s * lg; R[idx] += s * rg;
    }
  }

  function addTaikoHit(t0: number, amp = 0.72, punch = 1.2, pan = 0.0, pitchHi = 148, pitchLo = 40, click = 0.45) {
    const start = Math.round(t0 * SR), len = Math.round(0.65 * SR);
    const [lg, rg] = panGains(pan);
    const rng = makeRng(Math.round(t0 * 10000));
    let phase = 0, lp = 0;
    for (let i = 0; i < len; i++) {
      const idx = start + i;
      if (idx < 0 || idx >= nSamples) continue;
      const dt = i / SR;
      phase += (2 * Math.PI * (pitchLo + (pitchHi - pitchLo) * Math.exp(-dt * 34))) / SR;
      const sub = Math.tanh(Math.sin(phase) * Math.exp(-dt * (6.2 / punch)) * 1.75) * 0.85;
      const nz = rng();
      lp = lp * 0.82 + nz * 0.18;
      const slap = (nz - lp) * Math.exp(-dt * 210) * click + lp * Math.exp(-dt * 16) * 0.25;
      const s = (sub + slap) * amp;
      L[idx] += s * lg; R[idx] += s * rg;
    }
  }

  function addStrings(t0: number, dur: number, freqs: number[], amp = 0.20, attack = 0.9, release = 1.1) {
    const start = Math.round(t0 * SR), len = Math.round(dur * SR);
    const detunes = [0.9968, 0.999, 1.0012, 1.0034];
    const vAmp = amp / Math.sqrt(freqs.length);
    for (let fi = 0; fi < freqs.length; fi++) {
      const f0 = freqs[fi];
      const [lg, rg] = panGains(((fi % 2) * 2 - 1) * 0.45);
      const phases = new Float64Array(detunes.length);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const idx = start + i;
        if (idx < 0 || idx >= nSamples) continue;
        const dt = i / SR;
        const env = Math.pow(Math.min(1, dt / attack), 1.3) * Math.pow(Math.min(1, (dur - dt) / release), 1.4);
        const vib = 1 + 0.0030 * Math.sin(2 * Math.PI * 5.0 * dt + fi);
        let raw = 0;
        for (let d = 0; d < detunes.length; d++) {
          phases[d] = (phases[d] + (f0 * detunes[d] * vib) / SR) % 1;
          raw += phases[d] * 2 - 1;
        }
        const alpha = (2 * Math.PI * 1900) / (SR + 2 * Math.PI * 1900);
        lp += alpha * (raw / detunes.length - lp);
        const s = lp * env * vAmp;
        L[idx] += s * lg; R[idx] += s * rg;
      }
    }
  }

  function addShepardRiser(t0: number, dur: number, amp = 0.36) {
    const start = Math.round(t0 * SR), len = Math.round(dur * SR);
    const rng = makeRng(7777);
    const ph = new Float64Array(4);
    let lpL = 0, lpR = 0;
    for (let i = 0; i < len; i++) {
      const idx = start + i;
      if (idx < 0 || idx >= nSamples) continue;
      const u = i / len;
      const env = Math.pow(u, 2.2) * (1 - Math.max(0, (u - 0.96) / 0.04));
      let shep = 0;
      for (let o = 0; o < 4; o++) {
        const pos = (o + u * 1.5) % 4;
        ph[o] += (2 * Math.PI * (110 * Math.pow(2, pos))) / SR;
        shep += Math.sin(ph[o]) * Math.exp(-Math.pow((pos - 2.0) / 1.15, 2));
      }
      const alpha = 0.015 + 0.55 * u * u;
      lpL += alpha * (rng() - lpL); lpR += alpha * (rng() - lpR);
      L[idx] += (shep * 0.26 + lpL * 0.52) * env * amp;
      R[idx] += (shep * 0.26 + lpR * 0.52) * env * amp;
    }
  }

  return { L, R, addPipeOrgan, addBrassBraaam, addFeltPiano, addCelloPulse, addClockTick, addTaikoHit, addStrings, addShepardRiser };
}

function defaultBlocks(dropStart: number): ScoreBlock[] {
  const s = dropStart / 42.5;
  return [
    { t0: 0.00 * s, t1:  9.50 * s, chord: "Dm",    orgAmp: 0.22, strAmp: 0.00, stops: 0.34 },
    { t0: 9.50 * s, t1: 13.50 * s, chord: "C",     orgAmp: 0.24, strAmp: 0.12, stops: 0.44 },
    { t0: 13.50 * s, t1: 16.50 * s, chord: "Dm",   orgAmp: 0.28, strAmp: 0.14, stops: 0.56, braaam: 0.38 },
    { t0: 16.50 * s, t1: 19.50 * s, chord: "Bb",   orgAmp: 0.30, strAmp: 0.16, stops: 0.62 },
    { t0: 19.50 * s, t1: 22.50 * s, chord: "C",    orgAmp: 0.32, strAmp: 0.19, stops: 0.68, braaam: 0.34 },
    { t0: 22.50 * s, t1: 25.50 * s, chord: "Dm",   orgAmp: 0.34, strAmp: 0.21, stops: 0.72 },
    { t0: 25.50 * s, t1: 28.50 * s, chord: "Bb",   orgAmp: 0.36, strAmp: 0.23, stops: 0.78, braaam: 0.38 },
    { t0: 28.50 * s, t1: 31.50 * s, chord: "C",    orgAmp: 0.38, strAmp: 0.25, stops: 0.84, braaam: 0.38 },
    { t0: 31.50 * s, t1: 35.10 * s, chord: "Dm",   orgAmp: 0.44, strAmp: 0.27, stops: 0.92, braaam: 0.46 },
    { t0: 35.10 * s, t1: 37.90 * s, chord: "Bb",   orgAmp: 0.45, strAmp: 0.28, stops: 0.95, braaam: 0.44 },
    { t0: 37.90 * s, t1: 40.30 * s, chord: "C",    orgAmp: 0.46, strAmp: 0.29, stops: 0.98 },
    { t0: 40.30 * s, t1: dropStart + 0.02, chord: "Asus4", orgAmp: 0.48, strAmp: 0.30, stops: 1.00, braaam: 0.48 },
  ];
}

function writeWav(path: string, L: Float32Array, R: Float32Array) {
  const n = L.length, dataBytes = n * 4;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + dataBytes, 4); buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(Math.tanh(L[i] * 1.12) * 32767))), 44 + i * 4);
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(Math.tanh(R[i] * 1.12) * 32767))), 44 + i * 4 + 2);
  }
  writeFileSync(path, buf);
}

function main() {
  const [cfgPath, outDir] = process.argv.slice(2);
  if (!cfgPath || cfgPath === "--help" || !outDir) {
    console.log("Usage: bun compose_score.ts <project.json> <workDir>");
    process.exit(cfgPath === "--help" ? 0 : 1);
  }
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8")) as ProjectConfig;
  mkdirSync(outDir, { recursive: true });

  const dur = cfg.duration || 60.0;
  const nSamples = Math.round(SR * dur);
  const sc = cfg.score || {};
  const ostStart = sc.ostinatoStart ?? 13.5;
  const ostEnd = sc.ostinatoEnd ?? 31.5;
  const climaxStart = sc.climaxStart ?? ostEnd;
  const dropStart = sc.dropStart ?? 42.5;
  const revealStart = sc.revealStart ?? 44.3;
  const blocks = sc.blocks && sc.blocks.length > 0 ? sc.blocks : defaultBlocks(dropStart);
  const cuts = cfg.shots.map((s) => s.t);

  const chordAt = (t: number) => {
    for (const b of blocks) if (t >= b.t0 && t < b.t1) return CHORDS[b.chord] || CHORDS.Dm;
    return CHORDS.Dm;
  };

  const syn = createSynth(nSamples);
  for (const b of blocks) {
    const ch = CHORDS[b.chord] || CHORDS.Dm;
    const bDur = b.t1 - b.t0 + 0.15;
    syn.addPipeOrgan(b.t0, bDur, ch.organ, b.orgAmp, b.t0 === 0 ? 1.8 : 0.35, 0.38, b.stops, 0.18);
    if (b.strAmp > 0) syn.addStrings(b.t0, bDur, ch.strings, b.strAmp, 0.55, 0.40);
    if (b.braaam) syn.addBrassBraaam(b.t0, Math.min(2.8, b.t1 - b.t0), ch.root, b.braaam, 0.95);
  }

  syn.addTaikoHit(0.04, 0.44, 1.6, 0.0, 90, 36.71, 0.20);
  const openingPiano = sc.openingPiano || [
    [0.40, 293.66, -0.22], [2.50, 440.00, 0.22], [5.00, 349.23, -0.24],
    [7.50, 293.66,  0.24], [9.50, 329.63, -0.20], [11.50, 392.00, 0.22],
  ];
  for (const [pt, pf, pp] of openingPiano) if (pt < ostStart) syn.addFeltPiano(pt, pf, 3.0, 0.22, pp, 0.46);
  for (let t = 0.75, k = 0; t < ostStart - 0.05; t += 0.75, k++) {
    syn.addClockTick(t, 0.13 + 0.09 * (t / Math.max(1, ostStart)), k % 2 === 0 ? -0.18 : 0.18, k % 2 === 0);
  }
  for (const ct of cuts.filter((c) => c > 0.1 && c < ostStart)) {
    syn.addTaikoHit(ct, 0.44 + 0.02 * ct, 1.25, ct % 2 === 0 ? -0.15 : 0.15, 118, 40, 0.38);
  }
  if (ostStart > 2.2) syn.addShepardRiser(ostStart - 1.9, 1.88, 0.26);

  const ostSpan = Math.max(0.5, ostEnd - ostStart);
  for (let t = ostStart, s = 0; t < ostEnd - 0.05; t += 0.16667, s++) {
    const prog = (t - ostStart) / ostSpan;
    const ch = chordAt(t);
    const note = ch.arp[s % ch.arp.length];
    const pan = Math.sin(s * 0.55) * 0.38;
    const accent = s % 4 === 0 ? 1.0 : (s % 2 === 0 ? 0.72 : 0.52);
    syn.addCelloPulse(t, note, (0.11 + 0.08 * prog) * accent, pan, 0.36 + 0.54 * prog);
    if (s % 2 === 0) syn.addFeltPiano(t, note * 2, 0.80, (0.09 + 0.06 * prog) * accent, -pan * 0.7, 0.46 + 0.34 * prog);
    if (s % 2 === 0) syn.addClockTick(t, (0.12 + 0.08 * prog) * (s % 4 === 0 ? 1.0 : 0.6), pan * 0.5, s % 4 === 0);
    if (s % 8 === 0) syn.addTaikoHit(t, 0.45 + 0.22 * prog, 1.0, pan * 0.3, 132, 42, 0.44);
  }
  for (const ct of cuts.filter((c) => c >= ostStart && c < ostEnd)) {
    syn.addTaikoHit(ct, 0.76, 1.3, (ct * 10) % 2 ? -0.2 : 0.2, 155, 40, 0.58);
  }

  const climaxCuts = cuts.filter((c) => c >= climaxStart && c < dropStart);
  for (let i = 0; i < climaxCuts.length; i++) {
    const ct = climaxCuts[i];
    const prog = i / Math.max(1, climaxCuts.length - 1);
    const ch = chordAt(ct);
    const pan = (i % 2 === 0 ? -1 : 1) * (0.20 + 0.42 * prog);
    syn.addTaikoHit(ct, 0.72 + 0.24 * prog, 1.0 - 0.30 * prog, pan, 145 + 100 * prog, 40 + 16 * prog, 0.65 + 0.35 * prog);
    syn.addClockTick(ct, 0.24 + 0.14 * prog, -pan, true);
    syn.addFeltPiano(ct, ch.arp[(i * 2) % ch.arp.length] * 2, 0.80 - 0.30 * prog, 0.18 + 0.08 * prog, -pan, 0.85);
  }
  const riserDur = Math.min(6.28, Math.max(1.5, dropStart - climaxStart - 0.2));
  syn.addShepardRiser(dropStart - riserDur - 0.02, riserDur, 0.54);

  const muteStart = Math.round(dropStart * SR), muteEnd = Math.round(revealStart * SR);
  const fadeN = Math.round(0.032 * SR);
  for (let i = muteStart; i < Math.min(nSamples, muteEnd); i++) {
    if (i < muteStart + fadeN) { const g = 1 - (i - muteStart) / fadeN; syn.L[i] *= g; syn.R[i] *= g; }
    else { syn.L[i] = 0; syn.R[i] = 0; }
  }
  const dropDur = revealStart - dropStart;
  if (dropDur > 0.4) {
    syn.addFeltPiano(dropStart + 0.04, 1479.98, Math.min(1.75, dropDur - 0.05), 0.14, 0.0, 0.35);
    syn.addClockTick(dropStart + dropDur * 0.33, 0.16, -0.15, true);
    syn.addClockTick(dropStart + dropDur * 0.67, 0.18,  0.15, false);
    syn.addShepardRiser(revealStart - 0.62, 0.62, 0.20);
  }

  const finaleDur = Math.max(2.0, dur - revealStart);
  syn.addTaikoHit(revealStart, 0.98, 2.2, 0.0, 130, 36.71, 0.58);
  syn.addBrassBraaam(revealStart, Math.min(6.8, finaleDur), 36.71, 0.42, 0.95);
  syn.addPipeOrgan(revealStart, finaleDur, [36.71, 73.42, 110.0, 146.83, 185.00, 220.0, 277.18, 329.63, 440.0], 0.50, 0.14, 4.5, 0.86, -0.25);
  syn.addStrings(revealStart, finaleDur, [587.33, 739.99, 880.0, 1174.66], 0.27, 0.35, 4.2);

  const codaNotes = sc.codaPiano || [
    [revealStart + 0.02, 587.33, -0.25, 0.24],
    [revealStart + 2.70, 739.99,  0.25, 0.24],
    [revealStart + 5.30, 880.00, -0.20, 0.20],
    [revealStart + 7.10, 659.25,  0.22, 0.18],
    [revealStart + 8.70, 739.99, -0.22, 0.18],
    [revealStart + 10.30, 587.33, 0.18, 0.17],
    [revealStart + 12.10, 440.00, 0.00, 0.16],
  ];
  for (const [ct, cf, cp, ca] of codaNotes) if (ct < dur - 0.5) syn.addFeltPiano(ct, cf, 4.8, ca, cp, 0.48);

  const rawWav = join(outDir, "score_raw.wav");
  writeWav(rawWav, syn.L, syn.R);

  const fadeOut = cfg.fadeOut ?? 2.2;
  const master = join(outDir, "cinema_master.m4a");
  const res = spawnSync("ffmpeg", [
    "-y", "-v", "error", "-i", rawWav,
    "-af", [
      "aecho=0.82:0.88:48|96|155:0.24|0.16|0.09",
      "equalizer=f=48:t=q:w=1.1:g=4.0",
      "equalizer=f=240:t=q:w=1.3:g=-1.6",
      "equalizer=f=3400:t=q:w=1.4:g=2.0",
      "loudnorm=I=-13.5:TP=-0.5:LRA=12",
      `afade=t=out:st=${(dur - fadeOut).toFixed(2)}:d=${fadeOut.toFixed(2)}`,
    ].join(","),
    "-c:a", "aac", "-ar", "48000", "-b:a", "256k", master,
  ], { stdio: "inherit" });
  if (res.status !== 0) throw new Error(`ffmpeg audio master failed (${res.status})`);
  console.log(`Score ready -> ${master} (${(statSync(master).size / 1024).toFixed(1)} KB, ${dur.toFixed(1)}s, 48 kHz)`);
}

main();
