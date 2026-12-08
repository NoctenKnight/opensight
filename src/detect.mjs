import fs from 'node:fs';
import path from 'node:path';
import { fileExists, isDirectory } from './utils.mjs';

export const OUTPUT_TYPES = [
  'website',
  'game',
  'video',
  'image',
  '3d',
  'document',
  'presentation',
];

const EXT_MAP = {
  // Images
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.webp': 'image',
  '.gif': 'image',
  '.svg': 'image',
  '.bmp': 'image',
  '.tiff': 'image',
  '.tif': 'image',
  '.heic': 'image',

  // Videos
  '.mp4': 'video',
  '.mov': 'video',
  '.webm': 'video',
  '.mkv': 'video',
  '.avi': 'video',
  '.m4v': 'video',

  // 3D Models
  '.glb': '3d',
  '.gltf': '3d',
  '.obj': '3d',
  '.stl': '3d',
  '.ply': '3d',
  '.fbx': '3d',
  '.usdz': '3d',
  '.usda': '3d',
  '.usdc': '3d',
  '.dae': '3d',
  '.blend': '3d',

  // Presentations
  '.pptx': 'presentation',
  '.ppt': 'presentation',
  '.key': 'presentation',
  '.odp': 'presentation',

  // Documents
  '.pdf': 'document',
  '.md': 'document',
  '.markdown': 'document',
  '.docx': 'document',
  '.doc': 'document',
  '.rtf': 'document',
  '.txt': 'document',
};

function sniffHtmlContent(htmlPath) {
  try {
    const snippet = fs.readFileSync(htmlPath, 'utf8').slice(0, 64 * 1024).toLowerCase();
    // Presentation frameworks
    if (
      snippet.includes('reveal.js') ||
      snippet.includes('class="reveal"') ||
      snippet.includes('class="slides"') ||
      snippet.includes('marpit') ||
      snippet.includes('remark.create') ||
      snippet.includes('data-slide')
    ) {
      return { type: 'presentation', reason: 'HTML slide deck markers detected' };
    }

    // Game frameworks / game loop markers
    if (
      snippet.includes('phaser') ||
      snippet.includes('pixi.js') ||
      snippet.includes('pixijs') ||
      snippet.includes('kaboom') ||
      snippet.includes('godot') ||
      snippet.includes('unityloader') ||
      (snippet.includes('<canvas') &&
        (snippet.includes('keydown') || snippet.includes('gameloop')))
    ) {
      return { type: 'game', reason: 'HTML5 game/canvas loop markers detected' };
    }
  } catch {
    // ignore read errors
  }
  return { type: 'website', reason: 'HTML file' };
}

function sniffDirectory(dirPath) {
  if (fileExists(path.join(dirPath, 'project.godot'))) {
    return { type: 'game', reason: 'Godot project (project.godot)' };
  }

  const pkgPath = path.join(dirPath, 'package.json');
  if (fileExists(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      const depNames = Object.keys(deps).map((d) => d.toLowerCase());
      if (depNames.some((d) => ['phaser', 'pixi.js', 'kaboom', 'excalibur', 'babylonjs'].includes(d))) {
        return { type: 'game', reason: 'Game framework dependency in package.json' };
      }
      if (depNames.some((d) => ['reveal.js', '@marp-team/marp-cli', 'slidev', '@slidev/cli'].includes(d))) {
        return { type: 'presentation', reason: 'Presentation framework dependency in package.json' };
      }
    } catch {
      // ignore invalid package.json
    }
  }

  const indexHtml = path.join(dirPath, 'index.html');
  if (fileExists(indexHtml)) {
    return sniffHtmlContent(indexHtml);
  }

  return { type: 'website', reason: 'Directory target' };
}

export function detectOutputType(target, explicitType = null) {
  if (explicitType) {
    const normalized = explicitType.toLowerCase();
    if (!OUTPUT_TYPES.includes(normalized)) {
      throw new Error(`Unsupported --type "${explicitType}". Expected one of: ${OUTPUT_TYPES.join(', ')}`);
    }
    return { type: normalized, reason: 'Explicit --type override', targetKind: isUrl(target) ? 'url' : 'path' };
  }

  if (isUrl(target)) {
    return { type: 'website', reason: 'HTTP/HTTPS URL', targetKind: 'url' };
  }

  const resolved = path.resolve(target);
  if (!fileExists(resolved)) {
    throw new Error(`Target not found: ${target}`);
  }

  if (isDirectory(resolved)) {
    const info = sniffDirectory(resolved);
    return { ...info, targetKind: 'directory', resolvedPath: resolved };
  }

  const ext = path.extname(resolved).toLowerCase();
  if (path.basename(resolved) === 'project.godot' || ext === '.godot') {
    return {
      type: 'game',
      reason: 'Godot project file (project.godot)',
      targetKind: 'file',
      resolvedPath: resolved,
    };
  }
  if (ext === '.html' || ext === '.htm') {
    const info = sniffHtmlContent(resolved);
    return { ...info, targetKind: 'file', resolvedPath: resolved };
  }

  if (EXT_MAP[ext]) {
    return {
      type: EXT_MAP[ext],
      reason: `File extension ${ext}`,
      targetKind: 'file',
      resolvedPath: resolved,
    };
  }

  throw new Error(`Could not auto-detect output type for "${target}". Pass --type <${OUTPUT_TYPES.join('|')}>.`);
}

export function isUrl(str) {
  return /^https?:\/\//i.test(str);
}
