const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcrypt');
const dbDir = path.join(__dirname);
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}
const dbPath = path.join(dbDir, 'streamflow.db');
const db = new sqlite3.Database(dbPath, (err) => {
  if (err) {
    console.error('Error connecting to database:', err.message);
  }
});

function createTables() {
  return new Promise((resolve, reject) => {
    db.serialize(() => {
      db.run(`CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        avatar_path TEXT,
        gdrive_api_key TEXT,
        user_role TEXT DEFAULT 'admin',
        status TEXT DEFAULT 'active',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )`);
      
      db.run(`CREATE TABLE IF NOT EXISTS videos (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        filepath TEXT NOT NULL,
        thumbnail_path TEXT,
        file_size INTEGER,
        duration REAL,
        format TEXT,
        resolution TEXT,
        bitrate INTEGER,
        fps TEXT,
        user_id TEXT,
        folder_id TEXT,
        upload_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id)
      )`);

      db.run(`CREATE TABLE IF NOT EXISTS media_folders (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        user_id TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id)
      )`);
      
      db.run(`CREATE TABLE IF NOT EXISTS streams (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        video_id TEXT,
        rtmp_url TEXT NOT NULL,
        stream_key TEXT NOT NULL,
        platform TEXT,
        platform_icon TEXT,
        bitrate INTEGER DEFAULT 2500,
        resolution TEXT,
        fps INTEGER DEFAULT 30,
        orientation TEXT DEFAULT 'horizontal',
        loop_video BOOLEAN DEFAULT 1,
        schedule_time TIMESTAMP,
        duration INTEGER,
        status TEXT DEFAULT 'offline',
        status_updated_at TIMESTAMP,
        start_time TIMESTAMP,
        end_time TIMESTAMP,
        use_advanced_settings BOOLEAN DEFAULT 0,
        youtube_monetization BOOLEAN DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        user_id TEXT,
        FOREIGN KEY (user_id) REFERENCES users(id),
        FOREIGN KEY (video_id) REFERENCES videos(id)
      )`);
      
      db.run(`CREATE TABLE IF NOT EXISTS stream_history (
        id TEXT PRIMARY KEY,
        stream_id TEXT,
        title TEXT NOT NULL,
        platform TEXT,
        platform_icon TEXT,
        video_id TEXT,
        video_title TEXT,
        resolution TEXT,
        bitrate INTEGER,
        fps INTEGER,
        start_time TIMESTAMP,
        end_time TIMESTAMP,
        duration INTEGER,
        use_advanced_settings BOOLEAN DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        user_id TEXT,
        FOREIGN KEY (user_id) REFERENCES users(id),
        FOREIGN KEY (stream_id) REFERENCES streams(id),
        FOREIGN KEY (video_id) REFERENCES videos(id)
      )`);

      db.run(`CREATE TABLE IF NOT EXISTS playlists (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        is_shuffle BOOLEAN DEFAULT 0,
        user_id TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id)
      )`);

      db.run(`CREATE TABLE IF NOT EXISTS playlist_videos (
        id TEXT PRIMARY KEY,
        playlist_id TEXT NOT NULL,
        video_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
        FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
      )`);

      db.run(`CREATE TABLE IF NOT EXISTS playlist_audios (
        id TEXT PRIMARY KEY,
        playlist_id TEXT NOT NULL,
        audio_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
        FOREIGN KEY (audio_id) REFERENCES videos(id) ON DELETE CASCADE
      )`);
      
      db.run(`ALTER TABLE users ADD COLUMN user_role TEXT DEFAULT 'admin'`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding user_role column:', err.message);
        }
      });
      
      db.run(`ALTER TABLE users ADD COLUMN status TEXT DEFAULT 'active'`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding status column:', err.message);
        }
      });

      db.run(`ALTER TABLE users ADD COLUMN youtube_client_id TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_client_id column:', err.message);
        }
      });

      db.run(`ALTER TABLE users ADD COLUMN youtube_client_secret TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_client_secret column:', err.message);
        }
      });

      db.run(`ALTER TABLE users ADD COLUMN youtube_access_token TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_access_token column:', err.message);
        }
      });

      db.run(`ALTER TABLE users ADD COLUMN youtube_refresh_token TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_refresh_token column:', err.message);
        }
      });

      db.run(`ALTER TABLE users ADD COLUMN youtube_channel_id TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_channel_id column:', err.message);
        }
      });

      db.run(`ALTER TABLE users ADD COLUMN youtube_channel_name TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_channel_name column:', err.message);
        }
      });

      db.run(`ALTER TABLE users ADD COLUMN youtube_channel_thumbnail TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_channel_thumbnail column:', err.message);
        }
      });

      db.run(`ALTER TABLE users ADD COLUMN youtube_subscriber_count TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_subscriber_count column:', err.message);
        }
      });

      db.run(`ALTER TABLE streams ADD COLUMN youtube_broadcast_id TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_broadcast_id column:', err.message);
        }
      });

      db.run(`ALTER TABLE streams ADD COLUMN youtube_stream_id TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_stream_id column:', err.message);
        }
      });

      db.run(`ALTER TABLE streams ADD COLUMN youtube_description TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_description column:', err.message);
        }
      });

      db.run(`ALTER TABLE streams ADD COLUMN youtube_privacy TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_privacy column:', err.message);
        }
      });

      db.run(`ALTER TABLE streams ADD COLUMN youtube_category TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_category column:', err.message);
        }
      });

      db.run(`ALTER TABLE streams ADD COLUMN youtube_tags TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_tags column:', err.message);
        }
      });

      db.run(`ALTER TABLE streams ADD COLUMN youtube_thumbnail TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_thumbnail column:', err.message);
        }
      });

      db.run(`CREATE TABLE IF NOT EXISTS stream_rotations (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        gap_minutes INTEGER DEFAULT 10,
        is_loop INTEGER DEFAULT 1,
        status TEXT DEFAULT 'inactive',
        current_index INTEGER DEFAULT 0,
        next_run_at TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id)
      )`);

      db.run(`CREATE TABLE IF NOT EXISTS rotation_items (
        id TEXT PRIMARY KEY,
        rotation_id TEXT NOT NULL,
        order_index INTEGER NOT NULL,
        video_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        tags TEXT,
        thumbnail_path TEXT,
        privacy TEXT DEFAULT 'unlisted',
        category TEXT DEFAULT '22',
        youtube_monetization INTEGER DEFAULT 0,
        start_time TEXT,
        end_time TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (rotation_id) REFERENCES stream_rotations(id) ON DELETE CASCADE,
        FOREIGN KEY (video_id) REFERENCES videos(id)
      )`);

      // "Key streams" – named, reusable YouTube liveStream (RTMP ingestion) resources.
      // A single stream's "Stream Name" is looked up here: if a key stream with that
      // name already exists for the user+channel it is reused (same RTMP url/key),
      // otherwise a new one is created and remembered under this name.
      db.run(`CREATE TABLE IF NOT EXISTS stream_keys (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        youtube_channel_id TEXT,
        name TEXT NOT NULL,
        youtube_stream_id TEXT,
        youtube_stream_key TEXT,
        youtube_rtmp_url TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id)
      )`);
      db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_stream_keys_name ON stream_keys(user_id, youtube_channel_id, name)`);

      // Add start_time, end_time, and repeat_mode columns to stream_rotations table
      db.run(`ALTER TABLE stream_rotations ADD COLUMN start_time TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding start_time column to stream_rotations:', err.message);
        }
      });

      db.run(`ALTER TABLE stream_rotations ADD COLUMN end_time TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding end_time column to stream_rotations:', err.message);
        }
      });

      db.run(`ALTER TABLE stream_rotations ADD COLUMN repeat_mode TEXT DEFAULT 'none'`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding repeat_mode column to stream_rotations:', err.message);
        }
      });

      db.run(`ALTER TABLE rotation_items ADD COLUMN original_thumbnail_path TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding original_thumbnail_path column to rotation_items:', err.message);
        }
      });

      db.run(`ALTER TABLE rotation_items ADD COLUMN youtube_monetization INTEGER DEFAULT 0`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_monetization column to rotation_items:', err.message);
        }
      });

      db.run(`ALTER TABLE stream_rotations ADD COLUMN key_stream_name TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding key_stream_name column to stream_rotations:', err.message);
        }
      });

      db.run(`ALTER TABLE stream_rotations ADD COLUMN youtube_channel_id TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_channel_id column to stream_rotations:', err.message);
        }
      });

      db.run(`ALTER TABLE users ADD COLUMN youtube_redirect_uri TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_redirect_uri column:', err.message);
        }
      });

      db.run(`CREATE TABLE IF NOT EXISTS youtube_channels (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        channel_name TEXT,
        channel_thumbnail TEXT,
        subscriber_count TEXT DEFAULT '0',
        access_token TEXT,
        refresh_token TEXT,
        is_default INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )`, (err) => {
        if (err && !err.message.includes('already exists')) {
          console.error('Error creating youtube_channels table:', err.message);
        }
      });

      db.run(`ALTER TABLE streams ADD COLUMN youtube_channel_id TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_channel_id column to streams:', err.message);
        }
      });

      db.run(`ALTER TABLE videos ADD COLUMN audio_codec TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding audio_codec column to videos:', err.message);
        }
      });

      db.run(`ALTER TABLE videos ADD COLUMN folder_id TEXT`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding folder_id column to videos:', err.message);
        }
      });

      db.run(`ALTER TABLE streams ADD COLUMN is_youtube_api INTEGER DEFAULT 0`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding is_youtube_api column to streams:', err.message);
        }
      });

      db.run(`ALTER TABLE users ADD COLUMN welcome_shown INTEGER DEFAULT 0`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding welcome_shown column to users:', err.message);
        }
      });

      db.run(`ALTER TABLE streams ADD COLUMN youtube_monetization INTEGER DEFAULT 0`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding youtube_monetization column to streams:', err.message);
        }
      });

      db.run(`ALTER TABLE users ADD COLUMN disk_limit INTEGER DEFAULT 0`, (err) => {
        if (err && !err.message.includes('duplicate column name')) {
          console.error('Error adding disk_limit column to users:', err.message);
        }
      });

      // --- Columns used by the AI translation / channel auth / rotation features.
      // These were previously only present in hand-migrated databases; make sure
      // a fresh install gets them too.
      const extraColumns = [
        ['users', 'ai_provider', 'TEXT'],
        // --- Languages the user starred in the language pickers (JSON array).
        ['users', 'favorite_languages', 'TEXT'],
        ['users', 'ai_model', 'TEXT'],
        ['users', 'ai_api_key', 'TEXT'],
        ['youtube_channels', 'auth_status', "TEXT DEFAULT 'connected'"],
        ['youtube_channels', 'auth_error', 'TEXT'],
        ['youtube_channels', 'source_language', "TEXT DEFAULT 'en'"],
        ['youtube_channels', 'localizations', 'TEXT'],
        ['youtube_channels', 'max_title_length', 'INTEGER DEFAULT 100'],
        // --- New wording of title/description (via the AI provider) for every new live.
        ['youtube_channels', 'vary_metadata', 'INTEGER DEFAULT 0'],
        ['stream_rotations', 'youtube_stream_id', 'TEXT'],
        ['stream_rotations', 'youtube_stream_key', 'TEXT'],
        ['stream_rotations', 'youtube_rtmp_url', 'TEXT'],
        ['stream_rotations', 'youtube_broadcast_id', 'TEXT'],
        // --- YouTube Studio-style ad settings (JSON) + per-stream localization settings
        ['streams', 'youtube_ad_settings', 'TEXT'],
        ['streams', 'youtube_localizations', 'TEXT'],
        ['streams', 'youtube_source_language', 'TEXT'],
        ['rotation_items', 'youtube_ad_settings', 'TEXT'],
        ['stream_rotations', 'youtube_ad_settings', 'TEXT'],
        ['stream_rotations', 'youtube_localizations', 'TEXT'],
        ['stream_rotations', 'youtube_source_language', 'TEXT'],
        // --- Recurring schedule for single streams (Repeat: none | daily | weekly)
        ['streams', 'repeat_mode', "TEXT DEFAULT 'none'"],
        ['streams', 'repeat_anchor_start', 'TEXT'],
        ['streams', 'repeat_anchor_end', 'TEXT'],
        // --- Named "key stream" (persistent YouTube RTMP ingestion key), reused
        // across edits/re-broadcasts the same way a rotation's name identifies its
        // key stream, plus the "Live Nonstop" flag (loop forever, no schedule).
        ['streams', 'key_stream_name', 'TEXT'],
        ['streams', 'nonstop', 'INTEGER DEFAULT 0'],
        // --- Fade the audio in over N seconds when a broadcast starts (0 = off).
        ['streams', 'audio_fade_in', 'INTEGER DEFAULT 0'],
        ['stream_rotations', 'audio_fade_in', 'INTEGER DEFAULT 0'],
        // --- YouTube "altered or synthetic content" (AI) disclosure: NULL = not set, 1 = yes, 0 = no.
        ['streams', 'youtube_ai_content', 'INTEGER'],
        ['stream_rotations', 'youtube_ai_content', 'INTEGER'],
        // --- Privacy to switch the video to once the live has ended: NULL/'' = keep, 'unlisted', 'private'.
        ['streams', 'youtube_after_end_privacy', 'TEXT'],
        ['stream_rotations', 'youtube_after_end_privacy', 'TEXT'],
        // --- Thumbnail rotation: more thumbnails per rotation item (JSON array of
        // {thumbnail_path, original_thumbnail_path}), used in turn, one per new live.
        ['rotation_items', 'extra_thumbnails', 'TEXT'],
        ['rotation_items', 'thumbnail_index', 'INTEGER DEFAULT 0'],
        // --- Playlist audio mixing: 'replace' (default, old behavior - background
        // music replaces the video's own audio) or 'mix' (both are mixed together,
        // each at its own gain).
        ['playlists', 'audio_mix_mode', "TEXT DEFAULT 'replace'"],
        ['playlists', 'video_audio_gain', 'REAL DEFAULT 1'],
        ['playlists', 'playlist_audio_gain', 'REAL DEFAULT 1'],
        // --- H.265 loop support: detected video codec, largest keyframe gap (s)
        // in the first minute, and whether "Optimize for loop" produced the file.
        ['videos', 'video_codec', 'TEXT'],
        ['videos', 'gop_seconds', 'REAL'],
        ['videos', 'loop_optimized', 'INTEGER DEFAULT 0']
      ];

      extraColumns.forEach(([table, column, type]) => {
        db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`, (err) => {
          if (err && !err.message.includes('duplicate column name')) {
            console.error(`Error adding ${column} column to ${table}:`, err.message);
          }
        });
      });

      // Saved translations, so the same title/description is never paid for twice
      // (rotations and repeating streams send identical text every day).
      db.run(`CREATE TABLE IF NOT EXISTS translation_cache (
        cache_key TEXT PRIMARY KEY,
        target_language TEXT,
        title TEXT,
        description TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )`, (err) => {
        if (err && !err.message.includes('already exists')) {
          console.error('Error creating translation_cache table:', err.message);
        }
      });

      db.run(`CREATE TABLE IF NOT EXISTS app_settings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        setting_key TEXT UNIQUE NOT NULL,
        setting_value TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )`, (err) => {
        if (err && !err.message.includes('already exists')) {
          console.error('Error creating app_settings table:', err.message);
        }
        resolve();
      });
    });
  });
}
function checkIfUsersExist() {
  return new Promise((resolve, reject) => {
    db.get('SELECT COUNT(*) as count FROM users', [], (err, result) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(result.count > 0);
    });
  });
}
async function initializeDatabase() {
  await createTables();
  console.log('Database tables initialized successfully');
}

module.exports = {
  db,
  checkIfUsersExist,
  initializeDatabase
};
