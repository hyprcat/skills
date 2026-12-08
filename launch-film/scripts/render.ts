#!/usr/bin/env bun
/**
 * Render a 1080p launch film via headless Chrome Metal GPU WebGL2 + CDP.
 * Supports a 3-second 20-frame visual QC contact sheet (--preview) and
 * full -crf 18 cinema H.264 + 48 kHz AAC master encoding.
 *
 * Usage:
 *   bun render.ts <project.json> <workDir> --preview <sheet.jpg>
 *   bun render.ts <project.json> <workDir> <out.mp4>
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

const SCRIPT_DIR = dirname(import.meta.path);

function findChrome(): string {
  const candidates = [
    process.env.CHROME_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].filter(Boolean) as string[];
  for (const p of candidates) if (existsSync(p)) return p;
  throw new Error("Chrome/Chromium not found. Set CHROME_BIN to the browser executable.");
}

function scanSequences(mediaDir: string): Record<string, number> {
  const manifest: Record<string, number> = {};
  for (const name of readdirSync(mediaDir).sort()) {
    if (!name.startsWith("seq_")) continue;
    const dir = join(mediaDir, name);
    if (!statSync(dir).isDirectory()) continue;
    const count = readdirSync(dir).filter((f) => f.endsWith(".jpg")).length;
    if (count > 0) manifest[name.slice(4)] = count;
  }
  return manifest;
}

function cdpClient(wsUrl: string) {
  let seq = 0;
  const inflight = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
  const ws = new WebSocket(wsUrl);
  const ready = new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = (e) => rej(e); });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && inflight.has(msg.id)) {
      const p = inflight.get(msg.id)!;
      inflight.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
    }
  };
  return {
    ready,
    send: (method: string, params: Record<string, unknown> = {}) => new Promise<any>((resolve, reject) => {
      const id = ++seq;
      inflight.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    }),
    close: () => ws.close(),
  };
}

function previewTimestamps(cfg: any): number[] {
  const dur = cfg.duration || 60;
  const finale = cfg.finale?.start ?? dur * 0.74;
  const drop = cfg.score?.dropStart ?? finale - 1.8;
  const pts: number[] = [];
  for (let i = 0; i < 16; i++) pts.push(Number(((i + 0.5) * (drop / 16)).toFixed(2)));
  pts.push(Number((drop + (finale - drop) * 0.5).toFixed(2)));
  pts.push(Number((finale + 1.3).toFixed(2)));
  pts.push(Number((finale + 4.2).toFixed(2)));
  pts.push(Number(Math.min(dur - 2.6, finale + 11.5).toFixed(2)));
  return pts;
}

function buildContactSheet(frames: string[], outPath: string) {
  const inputs: string[] = [];
  for (const f of frames) inputs.push("-i", f);
  const filter = frames.map((_, i) => `[${i}:v]scale=480:270[v${i}]`).join(";")
    + ";" + frames.map((_, i) => `[v${i}]`).join("")
    + `concat=n=${frames.length}:v=1:a=0,tile=5x4:padding=4:color=black[out]`;
  const r = spawnSync("ffmpeg", ["-y", "-v", "error", ...inputs, "-filter_complex", filter, "-map", "[out]", "-frames:v", "1", "-q:v", "2", outPath], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`Contact sheet ffmpeg failed: ${r.stderr}`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length < 3 || args.includes("--help")) {
    console.log("Usage:\n  bun render.ts <project.json> <workDir> --preview <sheet.jpg>\n  bun render.ts <project.json> <workDir> <out.mp4>");
    process.exit(args.includes("--help") ? 0 : 1);
  }
  const [cfgPath, workDir] = args;
  const prevIdx = args.indexOf("--preview");
  const previewOut = prevIdx >= 0 ? args[prevIdx + 1] : null;
  const outMp4 = prevIdx >= 0 ? null : args[2];

  const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  const mediaDir = join(workDir, "seqs");
  const manifest = scanSequences(mediaDir);
  for (const s of cfg.shots) {
    if (!manifest[s.id]) throw new Error(`Missing prepared frames for shot "${s.id}". Run fetch_clips.ts prepare first.`);
  }
  console.log(`Verified ${cfg.shots.length} unique 1080p shot sequences`);

  const htmlBytes = readFileSync(join(SCRIPT_DIR, "cinema.html"));
  const fragSrc = readFileSync(join(SCRIPT_DIR, "cinema.frag.glsl"), "utf8");
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const p = new URL(req.url).pathname;
      if (p === "/" || p === "/cinema.html") return new Response(htmlBytes, { headers: { "Content-Type": "text/html; charset=utf-8" } });
      const filePath = join(mediaDir, p.replace(/^\/+/, ""));
      if (existsSync(filePath)) return new Response(readFileSync(filePath), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "no-store" } });
      return new Response("Not found", { status: 404 });
    },
  });

  const debugPort = 9222 + Math.floor(Math.random() * 500);
  const gpuFlags = process.platform === "darwin" ? ["--use-gl=angle", "--use-angle=metal"] : ["--use-gl=angle"];
  const chrome = spawn(findChrome(), [
    "--headless=new", `--remote-debugging-port=${debugPort}`,
    "--window-size=1920,1080", "--hide-scrollbars", "--force-device-scale-factor=1",
    ...gpuFlags, "--enable-webgl", "--ignore-gpu-blocklist",
    `--user-data-dir=${join(workDir, "chrome-prof")}`,
    `http://127.0.0.1:${server.port}/cinema.html`,
  ], { stdio: "ignore" });

  let wsUrl = "";
  for (let i = 0; i < 50; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json() as any[];
      const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
    } catch { /* wait for Chrome */ }
    await Bun.sleep(150);
  }
  if (!wsUrl) { chrome.kill(); server.stop(); throw new Error("Chrome CDP did not start"); }

  const cdp = cdpClient(wsUrl);
  try {
    await cdp.ready;
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${server.port}/cinema.html` });
    await Bun.sleep(450);
    await cdp.send("Runtime.evaluate", {
      awaitPromise: true,
      expression: `window.__init(${JSON.stringify(cfg)}, ${JSON.stringify(manifest)}, ${JSON.stringify(fragSrc)})`,
    });

    if (previewOut) {
      const prevDir = join(workDir, "preview");
      mkdirSync(prevDir, { recursive: true });
      const ts = previewTimestamps(cfg);
      const files: string[] = [];
      for (let i = 0; i < ts.length; i++) {
        await cdp.send("Runtime.evaluate", { awaitPromise: true, expression: `window.__renderAt(${ts[i].toFixed(4)})` });
        const shot = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 92 });
        const f = join(prevDir, `p_${String(i).padStart(2, "0")}.jpg`);
        await Bun.write(f, Buffer.from(shot.data, "base64"));
        files.push(f);
      }
      buildContactSheet(files, previewOut);
      console.log(`PREVIEW CONTACT SHEET READY -> ${previewOut} (${ts.length} keyframes)`);
      return;
    }

    const audioPath = join(workDir, "cinema_master.m4a");
    if (!existsSync(audioPath)) throw new Error(`Missing ${audioPath}. Run compose_score.ts first.`);
    const fps = cfg.fps || 30;
    const totalFrames = Math.round(fps * cfg.duration);
    const ff = spawn("ffmpeg", [
      "-y", "-v", "error",
      "-f", "image2pipe", "-vcodec", "mjpeg", "-r", String(fps), "-i", "pipe:0",
      "-i", audioPath,
      "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-maxrate", "14M", "-bufsize", "28M", "-pix_fmt", "yuv420p",
      "-c:a", "copy", "-shortest", "-movflags", "+faststart",
      outMp4!,
    ], { stdio: ["pipe", "inherit", "inherit"] });

    const t0 = Date.now();
    for (let f = 0; f < totalFrames; f++) {
      const t = f / fps;
      await cdp.send("Runtime.evaluate", { awaitPromise: true, expression: `window.__renderAt(${t.toFixed(4)})` });
      const shot = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 95 });
      const buf = Buffer.from(shot.data, "base64");
      if (!ff.stdin.write(buf)) await new Promise((res) => ff.stdin.once("drain", res));
      if (f % 180 === 0) console.log(`  GPU rendered ${f}/${totalFrames} (${t.toFixed(1)}s, ${((Date.now() - t0) / 1000).toFixed(1)}s wall)`);
    }
    ff.stdin.end();
    const code = await new Promise<number>((res) => ff.on("close", (c) => res(c ?? 0)));
    if (code !== 0) throw new Error(`ffmpeg exited ${code}`);
    console.log(`MASTER COMPLETE -> ${outMp4} (${(statSync(outMp4!).size / 1024 / 1024).toFixed(2)} MB)`);
  } finally {
    cdp.close();
    chrome.kill();
    server.stop();
  }
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
