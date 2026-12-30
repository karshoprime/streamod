/**
 * Sends a thumbnail to YouTube in full quality.
 *
 * - Uses the original uploaded image, never the 320x180 "thumb-*.jpg" preview
 *   streamod makes for its own dashboard (older streams only stored that one;
 *   their original is found next to it by name).
 * - YouTube accepts up to 2 MB: an image that is larger is converted once to a
 *   high-quality JPEG (max 1920 px wide) instead of being rejected.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const THUMB_DIR = path.join(__dirname, '..', 'public', 'uploads', 'thumbnails');
const MAX_BYTES = 2 * 1024 * 1024;

function ffmpegBinary() {
  try {
    return require('./videoCodecService').getFfmpegPath();
  } catch (e) {
    try { return require('@ffmpeg-installer/ffmpeg').path; } catch (e2) { return 'ffmpeg'; }
  }
}

/** Full path of the best image for a stored thumbnail name or /uploads/... path. */
function resolveOriginalThumbnail(stored) {
  if (!stored || /^https?:\/\//i.test(stored)) return null;
  const base = path.basename(String(stored));
  const given = path.join(THUMB_DIR, base);
  if (base.startsWith('thumb-')) {
    const stem = path.parse(base.slice('thumb-'.length)).name;
    try {
      const originals = fs.readdirSync(THUMB_DIR)
        .filter(f => f !== base && !f.startsWith('thumb-') && !f.startsWith('yt-') && path.parse(f).name === stem)
        .map(f => path.join(THUMB_DIR, f));
      if (originals.length) return originals[0];
    } catch (e) { /* folder missing */ }
  }
  return fs.existsSync(given) ? given : null;
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    execFile(ffmpegBinary(), args, { timeout: 60000 }, (err) => (err ? reject(err) : resolve()));
  });
}

/** A file YouTube will accept (≤ 2 MB), converting only when needed. */
async function prepareForYouTube(fullPath) {
  const size = fs.statSync(fullPath).size;
  const ext = path.extname(fullPath).toLowerCase();
  if (size <= MAX_BYTES && ['.jpg', '.jpeg', '.png'].includes(ext)) {
    return { file: fullPath, mimeType: ext === '.png' ? 'image/png' : 'image/jpeg', converted: false };
  }
  const out = path.join(os.tmpdir(), `yt-thumb-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`);
  for (const [width, q] of [[1920, 2], [1920, 4], [1280, 4], [1280, 7]]) {
    await runFfmpeg(['-y', '-loglevel', 'error', '-i', fullPath, '-vf', `scale='min(${width},iw)':-2`, '-frames:v', '1', '-q:v', String(q), out]);
    if (fs.statSync(out).size <= MAX_BYTES) break;
  }
  return { file: out, mimeType: 'image/jpeg', converted: true };
}

/**
 * Uploads a stored thumbnail (file name or /uploads/thumbnails/... path) to a
 * YouTube video/broadcast. Returns true when YouTube accepted it.
 */
async function setYouTubeThumbnail(youtube, videoId, stored, logPrefix = '[Thumbnail]') {
  const original = resolveOriginalThumbnail(stored);
  if (!original) {
    console.warn(`${logPrefix} Thumbnail file not found: ${stored}`);
    return false;
  }
  const prepared = await prepareForYouTube(original);
  try {
    await youtube.thumbnails.set({
      videoId,
      media: { mimeType: prepared.mimeType, body: fs.createReadStream(prepared.file) }
    });
    const kb = Math.round(fs.statSync(prepared.file).size / 1024);
    console.log(`${logPrefix} Thumbnail set for ${videoId} (${path.basename(original)}, ${kb} KB${prepared.converted ? ', resized to fit 2 MB' : ''})`);
    return true;
  } finally {
    if (prepared.converted) fs.unlink(prepared.file, () => {});
  }
}

module.exports = { setYouTubeThumbnail, resolveOriginalThumbnail, prepareForYouTube };
