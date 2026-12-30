/**
 * Sends a thumbnail to YouTube in full quality.
 *
 * - Uses the original uploaded image, never the 320x180 "thumb-*.jpg" preview
 *   streamod makes for its own dashboard (older streams only stored that one;
 *   their original is found next to it by name).
 * - YouTube (thumbnails.set, 2026) takes JPG/PNG up to 50 MB and recommends
 *   3840x2160. Larger files are converted once to a high-quality JPEG (max
 *   3840 px wide). If YouTube still refuses a big file, it is retried once as a
 *   <= 2 MB JPEG (the old limit) so the live never ends up without a thumbnail.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const THUMB_DIR = path.join(__dirname, '..', 'public', 'uploads', 'thumbnails');
const MAX_BYTES = 50 * 1024 * 1024;   // current YouTube limit
const LEGACY_BYTES = 2 * 1024 * 1024;  // old limit, used only as a fallback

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

/** A file YouTube will accept (within maxBytes), converting only when needed. */
async function prepareForYouTube(fullPath, maxBytes = MAX_BYTES) {
  const size = fs.statSync(fullPath).size;
  const ext = path.extname(fullPath).toLowerCase();
  if (size <= maxBytes && ['.jpg', '.jpeg', '.png'].includes(ext)) {
    return { file: fullPath, mimeType: ext === '.png' ? 'image/png' : 'image/jpeg', converted: false };
  }
  const out = path.join(os.tmpdir(), `yt-thumb-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`);
  const steps = maxBytes > LEGACY_BYTES
    ? [[3840, 2], [3840, 4], [2560, 4], [1920, 4]]
    : [[1920, 2], [1920, 4], [1280, 4], [1280, 7]];
  for (const [width, q] of steps) {
    await runFfmpeg(['-y', '-loglevel', 'error', '-i', fullPath, '-vf', `scale='min(${width},iw)':-2`, '-frames:v', '1', '-q:v', String(q), out]);
    if (fs.statSync(out).size <= maxBytes) break;
  }
  return { file: out, mimeType: 'image/jpeg', converted: true };
}

async function sendThumbnail(youtube, videoId, prepared) {
  await youtube.thumbnails.set({
    videoId,
    media: { mimeType: prepared.mimeType, body: fs.createReadStream(prepared.file) }
  });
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
  let prepared = await prepareForYouTube(original);
  try {
    try {
      await sendThumbnail(youtube, videoId, prepared);
    } catch (err) {
      const status = err.code || err.response?.status;
      const bigFile = fs.statSync(prepared.file).size > LEGACY_BYTES;
      if (!bigFile || ![400, 413].includes(Number(status))) throw err;
      console.warn(`${logPrefix} YouTube refused the ${Math.round(fs.statSync(prepared.file).size / 1024)} KB thumbnail (${err.message}); retrying as a 2 MB JPEG`);
      if (prepared.converted) fs.unlink(prepared.file, () => {});
      prepared = await prepareForYouTube(original, LEGACY_BYTES);
      await sendThumbnail(youtube, videoId, prepared);
    }
    const kb = Math.round(fs.statSync(prepared.file).size / 1024);
    console.log(`${logPrefix} Thumbnail set for ${videoId} (${path.basename(original)}, ${kb} KB${prepared.converted ? ', converted to JPEG to fit the size limit' : ''})`);
    return true;
  } finally {
    if (prepared.converted) fs.unlink(prepared.file, () => {});
  }
}

module.exports = { setYouTubeThumbnail, resolveOriginalThumbnail, prepareForYouTube };
