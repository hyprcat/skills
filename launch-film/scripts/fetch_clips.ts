#!/usr/bin/env bun
/**
 * Search, audition, verify, and prepare native 1920x1080 landscape footage for a launch film.
 * Enforces zero clip repetition, 4-worker downloads, native 1920x1080 landscape check,
 * clean mid-clip decode verification, and full-range 30fps JPEG extraction.
 *
 * Subcommands:
 *   bun fetch_clips.ts search <query> [limit]
 *   bun fetch_clips.ts audition <workDir> <id1> <id2> ...
 *   bun fetch_clips.ts prepare <project.json> <workDir>
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

interface Shot { t: number; id: string; source?: string; }
interface ProjectConfig { duration: number; fps?: number; finale?: { start: number; fps?: number }; shots: Shot[]; }

function run(cmd: string, args: string[]) {
  return spawnSync(cmd, args, { encoding: "utf8" });
}

async function runPool<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>) {
  let idx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const current = items[idx++];
      await worker(current);
    }
  });
  await Promise.all(runners);
}

function mixkitUrl(id: string) {
  return `https://assets.mixkit.co/videos/${id}/${id}-1080.mp4`;
}

function downloadUrl(url: string, dest: string): boolean {
  if (existsSync(dest) && statSync(dest).size > 50_000) return true;
  const res = run("curl", ["-fsSL", "--retry", "2", "--retry-delay", "1", "--max-time", "45", "-o", dest, url]);
  return res.status === 0 && existsSync(dest) && statSync(dest).size > 50_000;
}

function probeClip(mp4: string): { ok: boolean; w: number; h: number; dur: number; reason?: string } {
  const res = run("ffprobe", [
    "-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=width,height:format=duration",
    "-of", "json", mp4,
  ]);
  if (res.status !== 0) return { ok: false, w: 0, h: 0, dur: 0, reason: "ffprobe failed" };
  try {
    const data = JSON.parse(res.stdout);
    const st = data.streams?.[0] || {};
    const w = Number(st.width || 0), h = Number(st.height || 0);
    const dur = Number(data.format?.duration || 0);
    if (w < 1920 || h < 1080 || w <= h) {
      return { ok: false, w, h, dur, reason: `not native 1080p landscape (${w}x${h})` };
    }
    const mid = Math.max(0.2, Math.min(dur * 0.5, 2.0)).toFixed(2);
    const dec = run("ffmpeg", ["-v", "error", "-ss", mid, "-i", mp4, "-t", "0.2", "-f", "null", "-"]);
    if (dec.status !== 0 || (dec.stderr && dec.stderr.trim().length > 0)) {
      return { ok: false, w, h, dur, reason: `decode error: ${dec.stderr?.trim() || dec.status}` };
    }
    return { ok: true, w, h, dur };
  } catch (e) {
    return { ok: false, w: 0, h: 0, dur: 0, reason: String(e) };
  }
}

async function cmdSearch(query: string, limit = 20) {
  const url = `https://mixkit.co/free-stock-video/search/?q=${encodeURIComponent(query)}`;
  const html = await (await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } })).text();
  const seen = new Set<string>();
  const hits: { id: string; slug: string }[] = [];
  for (const m of html.matchAll(/free-stock-video\/([a-z0-9-]+)-(\d+)\//g)) {
    const [, slug, id] = m;
    if (seen.has(id)) continue;
    seen.add(id);
    hits.push({ id, slug });
    if (hits.length >= limit) break;
  }
  for (const h of hits) console.log(`${h.id}\t${h.slug.replace(/-/g, " ")}`);
  console.error(`Found ${hits.length} unique Mixkit candidates for "${query}"`);
}

async function cmdAudition(workDir: string, ids: string[]) {
  const mp4Dir = join(workDir, "mp4");
  const thumbDir = join(workDir, "audition_thumbs");
  mkdirSync(mp4Dir, { recursive: true });
  mkdirSync(thumbDir, { recursive: true });

  const uniqueIds = [...new Set(ids)];
  const passed: string[] = [];
  await runPool(uniqueIds, 4, async (id) => {
    const mp4 = join(mp4Dir, `${id}.mp4`);
    if (!downloadUrl(mixkitUrl(id), mp4)) { console.error(`FAIL ${id}: download failed`); return; }
    const p = probeClip(mp4);
    if (!p.ok) { console.error(`REJECT ${id}: ${p.reason}`); return; }
    const thumb = join(thumbDir, `${id}.jpg`);
    const ss = Math.min(1.5, Math.max(0.2, p.dur * 0.35)).toFixed(2);
    const vf = `scale=480:270:flags=lanczos:force_original_aspect_ratio=increase,crop=480:270,drawbox=x=0:y=0:w=135:h=34:color=black@0.75:t=fill,drawtext=text='${id}':x=10:y=8:fontsize=22:fontcolor=white`;
    const r = run("ffmpeg", ["-y", "-v", "error", "-ss", ss, "-i", mp4, "-frames:v", "1", "-vf", vf, "-q:v", "3", thumb]);
    if (r.status === 0) { passed.push(id); console.log(`PASS ${id} (${p.w}x${p.h}, ${p.dur.toFixed(1)}s)`); }
  });

  if (passed.length === 0) throw new Error("No clips passed native 1080p landscape verification.");
  const cols = Math.min(5, passed.length);
  const rows = Math.ceil(passed.length / cols);
  const sheet = join(workDir, "audition.jpg");
  const inputs: string[] = [];
  for (const id of passed) inputs.push("-i", join(thumbDir, `${id}.jpg`));
  const concat = passed.map((_, i) => `[${i}:v]`).join("") + `concat=n=${passed.length}:v=1:a=0,tile=${cols}x${rows}:padding=4:color=black[out]`;
  const r = run("ffmpeg", ["-y", "-v", "error", ...inputs, "-filter_complex", concat, "-map", "[out]", "-frames:v", "1", "-q:v", "2", sheet]);
  if (r.status !== 0) throw new Error(`contact sheet failed: ${r.stderr}`);
  console.log(`AUDITION SHEET READY -> ${sheet} (${passed.length}/${uniqueIds.length} passed native 1080p)`);
}

async function cmdPrepare(cfgPath: string, workDir: string) {
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8")) as ProjectConfig;
  const cfgDir = dirname(resolve(cfgPath));
  const ids = cfg.shots.map((s) => s.id);
  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dupes.length > 0) throw new Error(`Clip repetition forbidden! Duplicate shot IDs: ${[...new Set(dupes)].join(", ")}`);

  const mp4Dir = join(workDir, "mp4");
  const seqRoot = join(workDir, "seqs");
  mkdirSync(mp4Dir, { recursive: true });
  mkdirSync(seqRoot, { recursive: true });

  const fps = cfg.fps || 30;
  const items = cfg.shots.map((s, i) => {
    const nextT = i + 1 < cfg.shots.length ? cfg.shots[i + 1].t : cfg.duration;
    const isFinale = cfg.finale && s.t >= cfg.finale.start;
    const effFps = isFinale ? (cfg.finale?.fps ?? 16) : fps;
    const neededSec = Math.max(1.5, (nextT - s.t) * (effFps / fps) + 0.6);
    return { shot: s, neededSec };
  });

  const errors: string[] = [];
  await runPool(items, 4, async ({ shot, neededSec }) => {
    const mp4 = join(mp4Dir, `${shot.id}.mp4`);
    const src = shot.source || `mixkit:${shot.id}`;
    if (src.startsWith("mixkit:")) {
      if (!downloadUrl(mixkitUrl(src.slice(7)), mp4)) { errors.push(`${shot.id}: download failed`); return; }
    } else if (src.startsWith("http://") || src.startsWith("https://")) {
      if (!downloadUrl(src, mp4)) { errors.push(`${shot.id}: download failed`); return; }
    } else {
      const localPath = isAbsolute(src) ? src : resolve(cfgDir, src);
      if (!existsSync(localPath)) { errors.push(`${shot.id}: local file not found (${localPath})`); return; }
      if (!existsSync(mp4)) copyFileSync(localPath, mp4);
    }

    const p = probeClip(mp4);
    if (!p.ok) { errors.push(`${shot.id}: ${p.reason}`); return; }

    const outSeq = join(seqRoot, `seq_${shot.id}`);
    mkdirSync(outSeq, { recursive: true });
    const existing = readdirSync(outSeq).filter((f) => f.endsWith(".jpg")).length;
    const wantFrames = Math.ceil(Math.min(p.dur, neededSec) * fps);
    if (existing >= wantFrames - 2) { console.log(`CACHED ${shot.id} (${existing} frames)`); return; }

    const extractSec = Math.min(p.dur, neededSec).toFixed(2);
    const vf = `fps=${fps},scale=1920:1080:flags=lanczos:force_original_aspect_ratio=increase,crop=1920:1080,format=yuvj420p`;
    const r = run("ffmpeg", [
      "-y", "-v", "error", "-i", mp4, "-t", extractSec,
      "-vf", vf, "-strict", "-1", "-q:v", "2", join(outSeq, "f_%04d.jpg"),
    ]);
    if (r.status !== 0) { errors.push(`${shot.id}: frame extract failed (${r.stderr?.trim()})`); return; }
    const count = readdirSync(outSeq).filter((f) => f.endsWith(".jpg")).length;
    console.log(`READY ${shot.id} (${p.w}x${p.h} -> ${count} frames)`);
  });

  if (errors.length > 0) throw new Error(`Clip preparation failed:\n  - ${errors.join("\n  - ")}`);
  console.log(`ALL ${cfg.shots.length} UNIQUE NATIVE 1080p CLIPS PREPARED -> ${seqRoot}`);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "--help") {
    console.log("Usage:\n  bun fetch_clips.ts search <query> [limit]\n  bun fetch_clips.ts audition <workDir> <id1> <id2> ...\n  bun fetch_clips.ts prepare <project.json> <workDir>");
    process.exit(cmd === "--help" ? 0 : 1);
  }
  if (cmd === "search") return cmdSearch(rest[0], Number(rest[1] || 20));
  if (cmd === "audition") return cmdAudition(rest[0], rest.slice(1));
  if (cmd === "prepare") return cmdPrepare(rest[0], rest[1]);
  throw new Error(`Unknown command: ${cmd}`);
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
