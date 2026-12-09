import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CDPBrowser } from '../cdp.mjs';
import { startStaticServer } from '../server.mjs';
import { ensureDir, execCmd, fileExists, openInDefaultApp, parseDurationSeconds } from '../utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function ensureSwiftHelper(name) {
  const cacheDir = path.join(os.homedir(), '.cache', 'opensight');
  ensureDir(cacheDir);
  const binPath = path.join(cacheDir, name);
  const srcPath = path.resolve(__dirname, '../native', `${name}.swift`);
  if (!fileExists(binPath) || fs.statSync(srcPath).mtimeMs > fs.statSync(binPath).mtimeMs) {
    const res = await execCmd('swiftc', ['-O', srcPath, '-o', binPath]);
    if (!res.ok) {
      throw new Error(`Failed to compile ${name}.swift: ${res.stderr}`);
    }
  }
  return binPath;
}

export async function inspectVideoWithBrowser(abs, ctx, { frameCount, timestamps, everySec, startSec, endSec, maxFrames }) {
  const server = await startStaticServer(path.dirname(abs), {
    '/video-probe.html': {
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><body style="margin:0;background:#000">
        <video id="v" muted playsinline preload="auto"></video>
        <script>
          window.__extractFrames = async (videoUrl, cfg) => {
            const v = document.getElementById('v');
            v.src = videoUrl;
            await new Promise((res, rej) => {
              v.onloadedmetadata = res;
              v.onerror = () => rej(new Error('Browser could not decode video format'));
            });
            const duration = v.duration || 0;
            const width = v.videoWidth || 0;
            const height = v.videoHeight || 0;
            const effEnd = cfg.endSec > 0 ? Math.min(duration || cfg.endSec, cfg.endSec) : Math.max(0.1, duration);

            let times = [];
            if (cfg.timestamps) {
              times = cfg.timestamps.split(',').map(s => Number(s.trim())).filter(n => Number.isFinite(n));
            } else if (cfg.everySec > 0) {
              for (let t = cfg.startSec; t <= effEnd && times.length < cfg.maxFrames; t += cfg.everySec) {
                times.push(Math.min(Math.max(0, effEnd - 0.05), t));
              }
            } else {
              const span = Math.max(0.1, effEnd - cfg.startSec);
              const count = Math.min(cfg.frameCount, cfg.maxFrames);
              if (count === 1) times = [cfg.startSec + span * 0.5];
              else {
                for (let i = 0; i < count; i++) {
                  times.push(Math.min(Math.max(0, effEnd - 0.05), cfg.startSec + (i / (count - 1)) * span));
                }
              }
            }

            const c = document.createElement('canvas');
            c.width = width || 1280;
            c.height = height || 720;
            const x = c.getContext('2d');
            const frames = [];
            for (let i = 0; i < times.length; i++) {
              const t = times[i];
              await new Promise((res) => {
                v.onseeked = res;
                v.currentTime = t;
              });
              x.drawImage(v, 0, 0, c.width, c.height);
              frames.push({
                index: i + 1,
                timeSeconds: Number(t.toFixed(2)),
                dataUrl: c.toDataURL('image/png'),
              });
            }
            return { width, height, duration: Number(duration.toFixed(3)), frames };
          };
        </script>
      </body></html>`,
    },
  });

  const browser = await CDPBrowser.launch({ headless: true, width: 1280, height: 720 });
  try {
    await browser.navigate(`${server.url}/video-probe.html`, 200);
    const videoUrl = `${server.url}/${encodeURIComponent(path.basename(abs))}`;
    const res = await browser.evaluate(
      `window.__extractFrames(${JSON.stringify(videoUrl)}, ${JSON.stringify({
        frameCount,
        timestamps,
        everySec,
        startSec,
        endSec,
        maxFrames,
      })})`
    );
    const captures = [];
    for (const f of res.frames) {
      const outPath = path.join(
        ctx.runDir,
        `frame_${String(f.index).padStart(4, '0')}_${f.timeSeconds.toFixed(2)}s.png`
      );
      const b64 = f.dataUrl.replace(/^data:image\/png;base64,/, '');
      fs.writeFileSync(outPath, Buffer.from(b64, 'base64'));
      captures.push({
        label: `frame_${String(f.index).padStart(2, '0')}@${f.timeSeconds}s`,
        path: outPath,
        width: res.width,
        height: res.height,
        timeSeconds: f.timeSeconds,
      });
    }
    return {
      width: res.width,
      height: res.height,
      durationSeconds: res.duration,
      captures,
    };
  } finally {
    await browser.close();
    await server.close();
  }
}

export async function inspectVideo(target, ctx, opts = {}) {
  const abs = path.resolve(target);
  const frameCount = Number(opts.frames || 6);
  const timestamps = opts.timestamps || '';
  const everySec = parseDurationSeconds(opts.every, 0);
  const startSec = parseDurationSeconds(opts.start, 0);
  const endSec = parseDurationSeconds(opts.end, -1);
  const maxFrames = Number(opts.maxFrames || 120);
  const captures = [];
  const issues = [];
  let metadata = { bytes: fs.statSync(abs).size };

  if (process.platform === 'darwin') {
    const helper = await ensureSwiftHelper('video_inspect');
    const args = [
      abs,
      ctx.runDir,
      String(frameCount),
      timestamps,
      String(everySec),
      String(startSec),
      String(endSec),
      String(maxFrames),
    ];
    const res = await execCmd(helper, args);
    if (!res.ok) {
      throw new Error(`Video inspection failed: ${res.stderr}`);
    }
    const info = JSON.parse(res.stdout);
    metadata = {
      ...metadata,
      width: info.width,
      height: info.height,
      durationSeconds: info.duration,
      fps: info.fps,
      totalEstimatedFrames: info.totalEstimatedFrames,
      intervalSeconds: everySec > 0 ? everySec : undefined,
    };
    for (const f of info.frameFiles) {
      captures.push({
        label: `frame_${String(f.index).padStart(2, '0')}@${f.timeSeconds}s`,
        path: f.path,
        width: info.width,
        height: info.height,
        timeSeconds: f.timeSeconds,
      });
    }
  } else {
    const ffprobe = await execCmd('ffprobe', [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height,r_frame_rate:format=duration',
      '-of', 'json',
      abs,
    ]);
    if (!ffprobe.ok) {
      const br = await inspectVideoWithBrowser(abs, ctx, {
        frameCount,
        timestamps,
        everySec,
        startSec,
        endSec,
        maxFrames,
      });
      metadata.width = br.width;
      metadata.height = br.height;
      metadata.durationSeconds = br.durationSeconds;
      captures.push(...br.captures);
    } else {
      const parsed = JSON.parse(ffprobe.stdout);
      const stream = parsed.streams?.[0] || {};
      const duration = Number(parsed.format?.duration || 0);
      metadata.width = stream.width;
      metadata.height = stream.height;
      metadata.durationSeconds = duration;
      const effEnd = endSec > 0 ? Math.min(duration || endSec, endSec) : Math.max(0.1, duration);
      let times = [];
      if (timestamps) {
        times = timestamps.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));
      } else if (everySec > 0) {
        for (let t = startSec; t <= effEnd && times.length < maxFrames; t += everySec) {
          times.push(Number(Math.min(Math.max(0, effEnd - 0.05), t).toFixed(2)));
        }
      } else {
        const span = Math.max(0.1, effEnd - startSec);
        const count = Math.min(frameCount, maxFrames);
        for (let i = 0; i < count; i++) {
          const t = count === 1 ? startSec + span * 0.5 : startSec + (i / (count - 1)) * span;
          times.push(Number(Math.min(Math.max(0, effEnd - 0.05), t).toFixed(2)));
        }
      }
      for (let i = 0; i < times.length; i++) {
        const t = times[i];
        const outPath = path.join(ctx.runDir, `frame_${String(i + 1).padStart(4, '0')}_${t.toFixed(2)}s.png`);
        await execCmd('ffmpeg', ['-y', '-ss', String(t), '-i', abs, '-frames:v', '1', outPath]);
        if (fileExists(outPath)) {
          captures.push({ label: `frame_${String(i + 1).padStart(2, '0')}@${t}s`, path: outPath, timeSeconds: t });
        }
      }
    }
  }

  if (captures.length === 0) {
    issues.push('No video frames could be extracted');
  }
  if (metadata.durationSeconds === 0) {
    issues.push('Video duration is 0 seconds');
  }

  if (opts.open) {
    await openInDefaultApp(abs);
  }

  return {
    type: 'video',
    target: abs,
    captures,
    metadata,
    issues,
    summary: `Extracted ${captures.length} video frames (${metadata.width || '?'}x${metadata.height || '?'}, ${metadata.durationSeconds || 0}s, ${metadata.fps || '?'} fps).`,
  };
}
