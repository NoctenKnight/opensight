import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
      throw new Error('Video inspection requires macOS AVFoundation or ffmpeg/ffprobe.');
    }
    const parsed = JSON.parse(ffprobe.stdout);
    const stream = parsed.streams?.[0] || {};
    const duration = Number(parsed.format?.duration || 0);
    metadata.width = stream.width;
    metadata.height = stream.height;
    metadata.durationSeconds = duration;
    const step = duration > 0 ? duration / Math.max(1, frameCount) : 1;
    for (let i = 0; i < frameCount; i++) {
      const t = Number((i * step).toFixed(2));
      const outPath = path.join(ctx.runDir, `frame_${String(i + 1).padStart(2, '0')}_${t}s.png`);
      await execCmd('ffmpeg', ['-y', '-ss', String(t), '-i', abs, '-frames:v', '1', outPath]);
      if (fileExists(outPath)) {
        captures.push({ label: `frame_${i + 1}@${t}s`, path: outPath, timeSeconds: t });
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
