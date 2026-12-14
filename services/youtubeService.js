const { google } = require('googleapis');
require('../utils/youtubeRetry');
const { encrypt, decrypt } = require('../utils/encryption');
const User = require('../models/User');
const Stream = require('../models/Stream');
const YoutubeChannel = require('../models/YoutubeChannel');
const StreamKey = require('../models/StreamKey');
const fs = require('fs');
const path = require('path');
const {
  normalizeAdSettings,
  buildMonetizationDetails,
  settingsFromMonetizationDetails,
  describeAdSettings,
  AD_BREAK_DURATIONS
} = require('./adSettings');
const { translateMetadata, varyMetadata } = require('./translationService');
const { sanitizeLanguageList, isExtendedLanguage } = require('../config/youtubeLanguages');
const notificationService = require('./notificationService');

function isInvalidGrantError(error) {
  return (
    error?.response?.data?.error === 'invalid_grant' ||
    error?.message?.includes('invalid_grant') ||
    error?.response?.data?.error_description?.includes('expired or revoked')
  );
}

/**
 * Call from any catch block that talked to YouTube with a channel's tokens.
 * Marks the channel expired (so the UI shows "Reconnect") and alerts once.
 */
async function handleYouTubeAuthError(channel, error) {
  if (!channel || !isInvalidGrantError(error)) return false;
  try {
    if (channel.auth_status !== 'expired') {
      await YoutubeChannel.update(channel.id, { auth_status: 'expired', auth_error: 'Token expired or revoked' });
    }
    notificationService.notify('channel_expired', {
      title: 'YouTube channel needs reconnect',
      message: 'The OAuth token was revoked or expired. Streams on this channel cannot start until you reconnect it in Settings → Integration.',
      channelName: channel.channel_name,
      key: channel.id
    });
  } catch (err) {
    console.error('[YouTubeService] Failed marking channel expired:', err.message);
  }
  return true;
}

/**
 * Removes a broadcast that was created on YouTube but never got a stream attached
 * (a later step failed). Without this every failed start leaves an empty
 * "Upcoming" broadcast behind on the channel.
 */
async function discardUnusedBroadcast(youtube, broadcastId, reason) {
  if (!youtube || !broadcastId) return false;
  try {
    await youtube.liveBroadcasts.delete({ id: broadcastId });
    console.warn(`[YouTubeService] Removed unused broadcast ${broadcastId} after a failed start (${reason})`);
    return true;
  } catch (cleanupError) {
    console.warn(`[YouTubeService] Could not remove unused broadcast ${broadcastId}: ${cleanupError.message}`);
    return false;
  }
}

const loggedAlreadyHasBroadcast = new Set();

// How long before End Time we let YouTube's own "auto stop" take over. Kept off
// for the bulk of a scheduled/nonstop stream so a brief hiccup (server restart,
// FFmpeg reconnect) doesn't make YouTube end the broadcast on its own — only
// turned on close to the real end, as a safety net so the broadcast still wraps
// up cleanly if our own termination logic doesn't fire for some reason.
const AUTO_STOP_LEAD_MS = 30 * 60 * 1000;

/**
 * Whether the broadcast's contentDetails.enableAutoStop should be on right now:
 * - Live Nonstop streams: always off (there is no "end" to auto-stop at).
 * - Scheduled streams (have end_time): off until AUTO_STOP_LEAD_MS before end_time,
 *   then on, so YouTube itself can close things out if our own stop logic misses.
 * - No schedule at all (ad-hoc "Go Live Now"): unchanged, YouTube default (on).
 */
function computeAutoStopEnabled(stream, now = new Date()) {
  if (stream.nonstop) return false;
  if (stream.end_time) {
    const endTime = new Date(stream.end_time);
    const autoStopFrom = new Date(endTime.getTime() - AUTO_STOP_LEAD_MS);
    return now >= autoStopFrom;
  }
  return true;
}

function getYouTubeOAuth2Client(clientId, clientSecret, redirectUri) {
  return new google.auth.OAuth2(clientId, clientSecret, redirectUri);
}

function omitUndefined(value) {
  return Object.fromEntries(
    Object.entries(value).filter(([, entryValue]) => entryValue !== undefined)
  );
}

/**
 * Builds an authenticated YouTube client for a channel row. Tokens refreshed by
 * google-auth-library are persisted back to the channel.
 */
function getYouTubeClientForChannel(user, channel, redirectUri) {
  const clientSecret = decrypt(user.youtube_client_secret);
  const accessToken = decrypt(channel.access_token);
  const refreshToken = channel.refresh_token ? decrypt(channel.refresh_token) : null;

  if (!clientSecret || !accessToken) {
    throw new Error('Failed to decrypt YouTube credentials');
  }

  const oauth2Client = getYouTubeOAuth2Client(
    user.youtube_client_id,
    clientSecret,
    redirectUri || user.youtube_redirect_uri || `http://localhost:${process.env.PORT || 7575}/auth/youtube/callback`
  );

  oauth2Client.setCredentials({
    access_token: accessToken,
    refresh_token: refreshToken || undefined
  });

  oauth2Client.on('tokens', async (tokens) => {
    try {
      const update = {};
      if (tokens.access_token) update.access_token = encrypt(tokens.access_token);
      if (tokens.refresh_token) update.refresh_token = encrypt(tokens.refresh_token);
      if (Object.keys(update).length > 0) {
        await YoutubeChannel.update(channel.id, update);
      }
    } catch (err) {
      console.error('[YouTubeService] Failed persisting refreshed tokens:', err.message);
    }
  });

  return google.youtube({ version: 'v3', auth: oauth2Client });
}

/**
 * Resolves user + channel for a stream and returns an authenticated client.
 */
async function getYouTubeClientForStream(stream, redirectUri) {
  const user = await User.findById(stream.user_id);
  if (!user || !user.youtube_client_id || !user.youtube_client_secret) {
    throw new Error('YouTube API credentials not configured');
  }

  let channel = stream.youtube_channel_id ? await YoutubeChannel.findById(stream.youtube_channel_id) : null;
  if (!channel) channel = await YoutubeChannel.findDefault(stream.user_id);
  if (!channel) {
    const channels = await YoutubeChannel.findAll(stream.user_id);
    channel = channels[0];
  }
  if (!channel || !channel.access_token) {
    throw new Error('YouTube channel not found or not connected');
  }

  return { user, channel, youtube: getYouTubeClientForChannel(user, channel, redirectUri) };
}

/**
 * Reads the current monetization state of a broadcast from YouTube.
 */
async function getBroadcastMonetization(youtube, broadcastId) {
  const response = await youtube.liveBroadcasts.list({
    part: 'id,snippet,status,monetizationDetails',
    id: broadcastId
  });

  const broadcast = response.data.items?.[0];
  if (!broadcast) {
    throw new Error(`Broadcast ${broadcastId} not found`);
  }

  const details = broadcast.monetizationDetails || {};
  return {
    broadcastId: broadcast.id,
    lifeCycleStatus: broadcast.status?.lifeCycleStatus || null,
    actualStartTime: broadcast.snippet?.actualStartTime || null,
    scheduledStartTime: broadcast.snippet?.scheduledStartTime || null,
    eligibleForAdsMonetization: details.eligibleForAdsMonetization,
    adsMonetizationStatus: details.adsMonetizationStatus || null,
    cuepointSchedule: details.cuepointSchedule || null,
    settings: settingsFromMonetizationDetails(details)
  };
}

/**
 * Applies YouTube Studio-style ad settings to a broadcast.
 * `settings` may be a boolean (legacy on/off), a JSON string or a settings object.
 * Returns the normalized settings that were applied.
 */
async function syncBroadcastMonetization(youtube, broadcastId, settings) {
  const adSettings = normalizeAdSettings(settings);

  const broadcastResponse = await youtube.liveBroadcasts.list({
    part: 'id,snippet,contentDetails,status,monetizationDetails',
    id: broadcastId
  });

  const currentBroadcast = broadcastResponse.data.items?.[0];
  if (!currentBroadcast) {
    throw new Error(`Broadcast ${broadcastId} not found`);
  }

  const currentSnippet = currentBroadcast.snippet || {};
  const currentContentDetails = currentBroadcast.contentDetails || {};
  const currentStatus = currentBroadcast.status || {};
  const currentMonitorStream = currentContentDetails.monitorStream || {};
  const monitorStream = omitUndefined({
    enableMonitorStream: currentMonitorStream.enableMonitorStream,
    broadcastStreamDelayMs:
      currentMonitorStream.enableMonitorStream !== undefined
        ? currentMonitorStream.broadcastStreamDelayMs ?? 0
        : undefined
  });

  // "Delay ads at start" is measured from the actual start when live, otherwise from now.
  const startTime = currentSnippet.actualStartTime ? new Date(currentSnippet.actualStartTime) : new Date();

  // Only send an "un-pause" timestamp when YouTube is actually pausing ads right now.
  const currentPause = currentBroadcast.monetizationDetails?.cuepointSchedule?.pauseAdsUntil;
  const unpause = !!currentPause && new Date(currentPause).getTime() > Date.now();

  // YouTube rejects the whole update when it dislikes one ad field, which used to
  // leave the broadcast with no ads at all. Try the full settings first, then
  // progressively simpler ones so monetization is still switched on.
  const variants = [['full', buildMonetizationDetails(adSettings, startTime, { unpause })]];
  if (variants[0][1].cuepointSchedule && variants[0][1].cuepointSchedule.pauseAdsUntil) {
    variants.push(['without pauseAdsUntil', buildMonetizationDetails(adSettings, startTime, { skipPause: true })]);
  }
  if (adSettings.enabled && adSettings.autoAds) {
    variants.push(['ads on, no automatic schedule', buildMonetizationDetails({ ...adSettings, autoAds: false }, startTime)]);
  }

  const requestBody = {
    id: broadcastId,
    snippet: omitUndefined({
      title: currentSnippet.title,
      description: currentSnippet.description || '',
      scheduledStartTime: currentSnippet.scheduledStartTime,
      scheduledEndTime: currentSnippet.scheduledEndTime
    }),
    contentDetails: omitUndefined({
      boundStreamId: currentContentDetails.boundStreamId,
      enableAutoStart: currentContentDetails.enableAutoStart,
      enableAutoStop: currentContentDetails.enableAutoStop,
      enableClosedCaptions: currentContentDetails.enableClosedCaptions,
      enableContentEncryption: currentContentDetails.enableContentEncryption,
      enableDvr: currentContentDetails.enableDvr,
      enableEmbed: currentContentDetails.enableEmbed,
      latencyPreference: currentContentDetails.latencyPreference,
      projection: currentContentDetails.projection,
      recordFromStart: currentContentDetails.recordFromStart,
      startWithSlate: currentContentDetails.startWithSlate,
      monitorStream: Object.keys(monitorStream).length > 0 ? monitorStream : undefined
    }),
    status: omitUndefined({
      privacyStatus: currentStatus.privacyStatus,
      selfDeclaredMadeForKids: currentStatus.selfDeclaredMadeForKids
    }),
    monetizationDetails: variants[0][1]
  };

  let appliedVariant = null;
  let lastError = null;
  for (const [label, monetizationDetails] of variants) {
    try {
      await youtube.liveBroadcasts.update({
        part: 'id,snippet,contentDetails,status,monetizationDetails',
        requestBody: { ...requestBody, monetizationDetails }
      });
      appliedVariant = label;
      break;
    } catch (error) {
      lastError = error;
      const status = error.response?.status || error.code;
      if (Number(status) !== 400) throw error;
      console.warn(`[YouTubeService] YouTube rejected ad settings (${label}) for broadcast ${broadcastId}: ${error.message}`);
    }
  }
  if (!appliedVariant) throw lastError;

  if (appliedVariant === 'full') {
    console.log(`[YouTubeService] Monetization synced for broadcast ${broadcastId}: ${describeAdSettings(adSettings)}`);
  } else {
    console.warn(`[YouTubeService] Monetization for broadcast ${broadcastId} applied in reduced form (${appliedVariant}); requested: ${describeAdSettings(adSettings)}`);
  }

  // Log what YouTube actually stored, so a setting it silently ignored is visible.
  try {
    const check = await youtube.liveBroadcasts.list({ part: 'monetizationDetails', id: broadcastId });
    console.log(`[YouTubeService] YouTube now reports for ${broadcastId}: ${JSON.stringify(check.data.items?.[0]?.monetizationDetails || null)}`);
  } catch (checkError) {
    console.warn(`[YouTubeService] Could not read back monetization for ${broadcastId}: ${checkError.message}`);
  }

  return adSettings;
}

/**
 * Inserts a manual ad break ("Run ad break" in YouTube Studio) into a live broadcast.
 */
async function insertAdBreak(youtube, broadcastId, durationSecs = 60) {
  const duration = AD_BREAK_DURATIONS.includes(parseInt(durationSecs, 10))
    ? parseInt(durationSecs, 10)
    : 60;

  const response = await youtube.liveBroadcasts.insertCuepoint({
    id: broadcastId,
    requestBody: {
      cueType: 'cueTypeAd',
      durationSecs: duration
    }
  });

  console.log(`[YouTubeService] Inserted ${duration}s ad break into broadcast ${broadcastId}`);
  return response.data;
}

/**
 * Translates title/description and writes them as YouTube localizations.
 * Returns the localizations object that was applied (may be empty).
 */
/**
 * Saves localizations on a video. If YouTube refuses the set (usually one of the
 * extra Studio-only language codes), saves it again without those languages.
 */
async function saveLocalizations(youtube, videoId, localizations) {
  try {
    await youtube.videos.update({
      part: 'localizations',
      requestBody: { id: videoId, localizations }
    });
    return localizations;
  } catch (error) {
    const status = error.response?.status || error.code;
    const extended = Object.keys(localizations).filter(isExtendedLanguage);
    if (Number(status) !== 400 || !extended.length) throw error;
    console.warn(`[YouTubeService] YouTube refused localizations for ${videoId} (${error.message}); retrying without: ${extended.join(', ')}`);
    const reduced = Object.fromEntries(Object.entries(localizations).filter(([code]) => !isExtendedLanguage(code)));
    if (!Object.keys(reduced).length) throw error;
    await youtube.videos.update({
      part: 'localizations',
      requestBody: { id: videoId, localizations: reduced }
    });
    return reduced;
  }
}

async function applyBroadcastLocalizations(youtube, videoId, { user, title, description, sourceLanguage, targetLanguages, maxTitleLength, channelName }) {
  const languages = sanitizeLanguageList(targetLanguages).filter(code => code !== sourceLanguage);
  if (!languages.length) return {};

  // defaultLanguage must be set before localizations are accepted by YouTube.
  const videoResponse = await youtube.videos.list({ part: 'snippet', id: videoId });
  const snippet = videoResponse.data.items?.[0]?.snippet;

  // The channel's name is never translated.
  const protectedTerms = [snippet?.channelTitle, channelName].filter(Boolean);

  const localizations = await translateMetadata({
    title,
    description: description || '',
    sourceLanguage: sourceLanguage || 'en',
    targetLanguages: languages,
    maxTitleLength: maxTitleLength || 100,
    user,
    protectedTerms
  });

  if (!Object.keys(localizations).length) {
    console.warn(`[YouTubeService] No localizations generated for ${videoId}`);
    return {};
  }

  if (snippet && snippet.defaultLanguage !== (sourceLanguage || 'en')) {
    await youtube.videos.update({
      part: 'snippet',
      requestBody: {
        id: videoId,
        snippet: {
          title: snippet.title,
          description: snippet.description || '',
          categoryId: snippet.categoryId || '22',
          tags: snippet.tags,
          defaultLanguage: sourceLanguage || 'en',
          defaultAudioLanguage: snippet.defaultAudioLanguage
        }
      }
    });
  }

  const saved = await saveLocalizations(youtube, videoId, localizations);

  console.log(`[YouTubeService] Applied ${Object.keys(saved).length} localization(s) to ${videoId}`);
  return saved;
}

/**
 * YouTube's "altered or synthetic content" (AI use) disclosure on a video or
 * live. value: 1 = yes, 0 = no, null/undefined = leave as it is.
 * The other status fields are sent back unchanged (videos.update replaces the
 * whole status part).
 */
const PRIVACY_RANK = { public: 2, unlisted: 1, private: 0 };

/**
 * "After the live ends" option: switches the finished live's video to
 * unlisted or private. Only ever makes it less visible (a private video is
 * never turned into an unlisted one). Best-effort, never throws.
 */
async function applyAfterEndPrivacy(streamOrId, reason = 'live ended') {
  try {
    const stream = typeof streamOrId === 'object' ? streamOrId : await Stream.findById(streamOrId);
    const target = stream && stream.youtube_after_end_privacy;
    if (!stream || !stream.is_youtube_api || !stream.youtube_broadcast_id || !['unlisted', 'private'].includes(target)) return false;

    const { youtube } = await getYouTubeClientForStream(stream);
    const resp = await youtube.videos.list({ part: 'status', id: stream.youtube_broadcast_id });
    const status = resp.data.items?.[0]?.status;
    if (!status) return false;
    if ((PRIVACY_RANK[status.privacyStatus] ?? 2) <= PRIVACY_RANK[target]) return true;

    await youtube.videos.update({
      part: 'status',
      requestBody: {
        id: stream.youtube_broadcast_id,
        status: {
          privacyStatus: target,
          embeddable: status.embeddable,
          license: status.license,
          publicStatsViewable: status.publicStatsViewable,
          selfDeclaredMadeForKids: status.selfDeclaredMadeForKids ?? status.madeForKids ?? false,
          ...(typeof status.containsSyntheticMedia === 'boolean' ? { containsSyntheticMedia: status.containsSyntheticMedia } : {})
        }
      }
    });
    console.log(`[YouTubeService] ${reason}: video ${stream.youtube_broadcast_id} set from ${status.privacyStatus} to ${target}`);
    return true;
  } catch (err) {
    console.warn(`[YouTubeService] Could not change privacy after the live ended: ${err.response?.data?.error?.message || err.message}`);
    return false;
  }
}

async function applyAiContentFlag(youtube, videoId, value) {
  if (value === null || value === undefined || value === '' || !videoId) return false;
  const flag = !!Number(value);
  try {
    const resp = await youtube.videos.list({ part: 'status', id: videoId });
    const status = resp.data.items?.[0]?.status;
    if (!status) return false;
    if (status.containsSyntheticMedia === flag) return true;
    await youtube.videos.update({
      part: 'status',
      requestBody: {
        id: videoId,
        status: {
          privacyStatus: status.privacyStatus,
          embeddable: status.embeddable,
          license: status.license,
          publicStatsViewable: status.publicStatsViewable,
          selfDeclaredMadeForKids: status.selfDeclaredMadeForKids ?? status.madeForKids ?? false,
          containsSyntheticMedia: flag
        }
      }
    });
    console.log(`[YouTubeService] AI content disclosure set to ${flag ? 'YES' : 'NO'} for ${videoId}`);
    return true;
  } catch (err) {
    console.warn(`[YouTubeService] Could not set AI content disclosure for ${videoId}: ${err.response?.data?.error?.message || err.message}`);
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Duplicate guard + metadata variation                                */
/* ------------------------------------------------------------------ */

function normalizeTitle(text) {
  return String(text || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

async function listUpcomingBroadcasts(youtube) {
  const items = [];
  let pageToken;
  for (let page = 0; page < 4; page++) {
    const resp = await youtube.liveBroadcasts.list({
      part: 'id,snippet,status,contentDetails',
      broadcastStatus: 'upcoming',
      broadcastType: 'all',
      maxResults: 50,
      pageToken
    });
    items.push(...(resp.data.items || []));
    pageToken = resp.data.nextPageToken;
    if (!pageToken) break;
  }
  return items;
}

/**
 * Title + description for a new live. With "vary metadata" on for the channel and
 * an AI provider set up, each live gets its own wording (same meaning), so the
 * channel's lives don't all carry identical metadata. Otherwise the original.
 */
async function resolveBroadcastMetadata({ user, channel, title, description, avoidTitles = [] }) {
  const original = { title, description: description || '', varied: false };
  if (!channel || !Number(channel.vary_metadata)) return original;
  if (!user || !user.ai_api_key || !user.ai_provider || user.ai_provider === 'google') {
    console.warn(`[YouTubeService] "Vary title & description" is on for ${channel.channel_name}, but it needs Claude, OpenAI or Gemini as the AI provider; using the original wording`);
    return original;
  }
  const varied = await varyMetadata({
    user,
    title,
    description: description || '',
    avoidTitles,
    protectedTerms: [channel.channel_name].filter(Boolean),
    maxTitleLength: channel.max_title_length || 100
  });
  if (!varied) return original;
  console.log(`[YouTubeService] Varied title for new live: "${title}" -> "${varied.title}"`);
  return { ...varied, varied: true };
}

/**
 * Gets the broadcast for a new live without ever leaving two "Upcoming" lives
 * for the same thing on the channel:
 *  - an Upcoming broadcast with the same title (original or varied), or already
 *    bound to the same stream key, that no stream in streamod uses (a leftover)
 *    is reused instead of creating another one;
 *  - any further leftovers like it are deleted;
 *  - only when there is none is a new broadcast inserted.
 * Upcoming broadcasts that belong to another stream in streamod are left alone.
 */
async function acquireBroadcast(youtube, { userId, ownStreamId = null, keyStreamId = null, matchTitles = [], requestBody }) {
  const titles = new Set(matchTitles.map(normalizeTitle).filter(Boolean));
  let upcoming = [];
  try {
    upcoming = await listUpcomingBroadcasts(youtube);
  } catch (err) {
    console.warn(`[YouTubeService] Could not check Upcoming broadcasts before creating one: ${err.message}`);
  }

  const candidates = upcoming.filter(b =>
    ['created', 'ready'].includes(b.status?.lifeCycleStatus) &&
    (titles.has(normalizeTitle(b.snippet?.title)) ||
      (!!keyStreamId && b.contentDetails?.boundStreamId === keyStreamId))
  );

  let reuse = null;
  let removed = 0;
  if (candidates.length) {
    const streams = await Stream.findAll(userId);
    const owned = new Set(streams.filter(s => s.id !== ownStreamId && s.youtube_broadcast_id).map(s => s.youtube_broadcast_id));
    for (const b of candidates) {
      if (owned.has(b.id)) {
        console.warn(`[YouTubeService] Upcoming broadcast ${b.id} ("${b.snippet?.title}") belongs to another stream; leaving it`);
        continue;
      }
      if (!reuse) { reuse = b; continue; }
      try {
        await youtube.liveBroadcasts.delete({ id: b.id });
        removed++;
        console.log(`[YouTubeService] Deleted duplicate Upcoming broadcast ${b.id} ("${b.snippet?.title}")`);
      } catch (err) {
        console.warn(`[YouTubeService] Could not delete duplicate Upcoming broadcast ${b.id}: ${err.message}`);
      }
    }
  }

  if (reuse) {
    try {
      const resp = await youtube.liveBroadcasts.update({
        part: 'id,snippet,status,contentDetails',
        requestBody: {
          id: reuse.id,
          snippet: {
            title: requestBody.snippet.title,
            description: requestBody.snippet.description || '',
            scheduledStartTime: requestBody.snippet.scheduledStartTime
          },
          status: requestBody.status,
          contentDetails: {
            enableDvr: reuse.contentDetails?.enableDvr ?? true,
            recordFromStart: reuse.contentDetails?.recordFromStart ?? true,
            ...requestBody.contentDetails,
            monitorStream: { enableMonitorStream: false, broadcastStreamDelayMs: 0 }
          }
        }
      });
      console.log(`[YouTubeService] Reusing Upcoming broadcast ${reuse.id} instead of creating a new one`);
      return { broadcast: resp.data, reused: true, removed };
    } catch (err) {
      console.warn(`[YouTubeService] Could not reuse Upcoming broadcast ${reuse.id} (${err.message}); replacing it`);
      await discardUnusedBroadcast(youtube, reuse.id, 'replaced by a new broadcast');
    }
  }

  const resp = await youtube.liveBroadcasts.insert({
    part: 'snippet,contentDetails,status',
    requestBody
  });
  return { broadcast: resp.data, reused: false, removed };
}

/**
 * Resolves the YouTube liveStream (RTMP ingestion resource) to bind a broadcast to.
 * Mirrors what rotations already do (reuse the same ingestion key across runs), but
 * keyed by a user-chosen "Stream Name" instead of the rotation's own name: if a key
 * stream with that name exists it is reused as-is (same RTMP url/key); otherwise a
 * new one is created and remembered under that name for next time.
 */
async function resolveKeyStream(youtube, { userId, channelId, name, fallbackTitle, currentStreamId }) {
  const trimmedName = (name || '').trim();

  // No named key (streams created by a rotation): keep the ingestion key the
  // stream already has. Creating a fresh key on every restart made the stream
  // drift away from the key its rotation tracks.
  if (!trimmedName && currentStreamId) {
    const response = await youtube.liveStreams.list({
      part: 'id,snippet,cdn,status',
      id: currentStreamId
    });
    const liveStream = response.data.items?.[0];
    if (liveStream && liveStream.cdn?.ingestionInfo) {
      console.log(`[YouTubeService] Keeping existing key stream ${liveStream.id}`);
      return {
        streamId: liveStream.id,
        streamKey: liveStream.cdn.ingestionInfo.streamName,
        rtmpUrl: liveStream.cdn.ingestionInfo.ingestionAddress,
        reused: true
      };
    }
  }

  if (trimmedName) {
    const existing = await StreamKey.findByName(userId, channelId, trimmedName);
    if (existing && existing.youtube_stream_id) {
      try {
        const response = await youtube.liveStreams.list({
          part: 'id,snippet,cdn,status',
          id: existing.youtube_stream_id
        });
        const liveStream = response.data.items?.[0];
        if (liveStream && liveStream.cdn?.ingestionInfo) {
          console.log(`[YouTubeService] Reusing key stream "${trimmedName}" (${liveStream.id})`);
          return {
            streamId: liveStream.id,
            streamKey: liveStream.cdn.ingestionInfo.streamName,
            rtmpUrl: liveStream.cdn.ingestionInfo.ingestionAddress,
            reused: true
          };
        }
      } catch (err) {
        console.warn(`[YouTubeService] Saved key stream "${trimmedName}" is no longer valid, creating a new one: ${err.message}`);
      }
    }
  }

  const streamResponse = await youtube.liveStreams.insert({
    part: 'snippet,cdn,contentDetails,status',
    requestBody: {
      snippet: {
        title: trimmedName || `${fallbackTitle} - Stream`
      },
      cdn: {
        frameRate: 'variable',
        ingestionType: 'rtmp',
        resolution: 'variable'
      },
      contentDetails: {
        // This is exactly what "Stream Name (key stream)" is for: rebind the SAME
        // ingestion key across multiple broadcasts. isReusable: false tells YouTube
        // the opposite - single-use only, and (per the API) not surfaced as a
        // manageable key in YouTube Studio at all, which is why it was showing up
        // there as an anonymous "auto-created" key instead of "Live_02". Rotations
        // never set this flag (so it defaults to reusable) and don't have this
        // problem - matching that here.
        isReusable: true
      }
    }
  });

  const liveStream = streamResponse.data;
  console.log(`[YouTubeService] Created live stream: ${liveStream.id}`);

  const result = {
    streamId: liveStream.id,
    streamKey: liveStream.cdn.ingestionInfo.streamName,
    rtmpUrl: liveStream.cdn.ingestionInfo.ingestionAddress,
    reused: false
  };

  if (trimmedName) {
    try {
      const existing = await StreamKey.findByName(userId, channelId, trimmedName);
      if (existing) {
        await StreamKey.update(existing.id, {
          youtubeStreamId: result.streamId,
          youtubeStreamKey: result.streamKey,
          youtubeRtmpUrl: result.rtmpUrl
        });
      } else {
        await StreamKey.create({
          userId,
          channelId,
          name: trimmedName,
          youtubeStreamId: result.streamId,
          youtubeStreamKey: result.streamKey,
          youtubeRtmpUrl: result.rtmpUrl
        });
      }
    } catch (err) {
      console.warn(`[YouTubeService] Could not save key stream "${trimmedName}": ${err.message}`);
    }
  }

  return result;
}

async function createYouTubeBroadcast(streamId, baseUrl) {
  try {
    return await createYouTubeBroadcastInner(streamId, baseUrl);
  } catch (error) {
    try {
      const stream = await Stream.findById(streamId);
      const channel = stream?.youtube_channel_id ? await YoutubeChannel.findById(stream.youtube_channel_id) : null;
      await handleYouTubeAuthError(channel, error);
    } catch (e) { /* ignore */ }
    throw error;
  }
}

async function createYouTubeBroadcastInner(streamId, baseUrl) {
  const stream = await Stream.findById(streamId);
  if (!stream) {
    throw new Error('Stream not found');
  }

  if (!stream.is_youtube_api) {
    return { success: true, message: 'Not a YouTube API stream' };
  }

  const user = await User.findById(stream.user_id);
  if (!user || !user.youtube_client_id || !user.youtube_client_secret) {
    throw new Error('YouTube API credentials not configured');
  }

  const selectedChannel = await YoutubeChannel.findById(stream.youtube_channel_id);
  if (!selectedChannel || !selectedChannel.access_token || !selectedChannel.refresh_token) {
    throw new Error('YouTube channel not found or not connected');
  }

  const clientSecret = decrypt(user.youtube_client_secret);
  const accessToken = decrypt(selectedChannel.access_token);
  const refreshToken = decrypt(selectedChannel.refresh_token);

  if (!clientSecret || !accessToken) {
    throw new Error('Failed to decrypt YouTube credentials');
  }

  const redirectUri = `${baseUrl}/auth/youtube/callback`;
  const oauth2Client = getYouTubeOAuth2Client(user.youtube_client_id, clientSecret, redirectUri);
  oauth2Client.setCredentials({
    access_token: accessToken,
    refresh_token: refreshToken
  });

  oauth2Client.on('tokens', async (tokens) => {
    if (tokens.access_token) {
      await YoutubeChannel.update(selectedChannel.id, {
        access_token: encrypt(tokens.access_token)
      });
    }
    if (tokens.refresh_token) {
      await YoutubeChannel.update(selectedChannel.id, {
        refresh_token: encrypt(tokens.refresh_token)
      });
    }
  });

  const youtube = google.youtube({ version: 'v3', auth: oauth2Client });

  // The saved broadcast may still be live on YouTube even though this stream's
  // RTMP credentials were cleared (e.g. the app restarted mid-stream and the
  // stream was revived by the scheduler). Creating a new broadcast then left two
  // broadcasts on the same key: the old one stays live, the new one sits in
  // "Upcoming". Pick the old broadcast back up instead.
  if (stream.youtube_broadcast_id && (!stream.rtmp_url || !stream.stream_key) && stream.youtube_stream_id) {
    try {
      const prevResp = await youtube.liveBroadcasts.list({
        part: 'id,status,contentDetails',
        id: stream.youtube_broadcast_id
      });
      const prev = prevResp.data.items?.[0];
      const prevStatus = prev?.status?.lifeCycleStatus || null;
      const stillUsable = ['ready', 'testing', 'testStarting', 'liveStarting', 'live'].includes(prevStatus);
      if (prev && stillUsable && prev.contentDetails?.boundStreamId === stream.youtube_stream_id) {
        const keyResp = await youtube.liveStreams.list({
          part: 'id,cdn',
          id: stream.youtube_stream_id
        });
        const key = keyResp.data.items?.[0];
        const ingestion = key?.cdn?.ingestionInfo;
        if (ingestion?.ingestionAddress && ingestion?.streamName) {
          await Stream.update(streamId, {
            rtmp_url: ingestion.ingestionAddress,
            stream_key: ingestion.streamName
          });
          console.log(`[YouTubeService] Stream ${streamId}: saved broadcast ${stream.youtube_broadcast_id} is still ${prevStatus} on YouTube, reusing it instead of creating a new one`);
          return {
            success: true,
            rtmpUrl: ingestion.ingestionAddress,
            streamKey: ingestion.streamName,
            broadcastId: stream.youtube_broadcast_id,
            streamId: stream.youtube_stream_id,
            reused: true
          };
        }
      }
    } catch (prevError) {
      console.warn(`[YouTubeService] Could not check saved broadcast ${stream.youtube_broadcast_id} for stream ${streamId}: ${prevError.message}`);
    }
  }

  if (stream.youtube_broadcast_id && stream.rtmp_url && stream.stream_key) {
    // Reusing a broadcast we already created blindly assumed it was still usable.
    // If it was already ended on YouTube's side (manually stopped in Studio, or
    // YouTube's own auto-stop kicked in) the old ingestion is dead — pushing FFmpeg
    // into it does nothing, so verify it's still alive before reusing it.
    const ENDED_LIFECYCLE_STATUSES = ['complete', 'revoked'];
    let reuseOk = true;
    try {
      const existingResp = await youtube.liveBroadcasts.list({
        part: 'status',
        id: stream.youtube_broadcast_id
      });
      const existingBroadcast = existingResp.data.items?.[0];
      const lifeCycleStatus = existingBroadcast?.status?.lifeCycleStatus || null;
      if (!existingBroadcast || ENDED_LIFECYCLE_STATUSES.includes(lifeCycleStatus)) {
        reuseOk = false;
        console.log(`[YouTubeService] Stream ${streamId}'s saved broadcast ${stream.youtube_broadcast_id} is ${lifeCycleStatus || 'gone'} on YouTube — creating a new broadcast instead of reusing it`);
      }
    } catch (checkError) {
      // Can't verify right now (transient API hiccup) — don't block a resume over it,
      // reuse optimistically like before.
      console.warn(`[YouTubeService] Could not verify broadcast status for stream ${streamId}, reusing anyway: ${checkError.message}`);
    }

    if (reuseOk) {
      if (!loggedAlreadyHasBroadcast.has(streamId)) {
        console.log(`[YouTubeService] Stream ${streamId} already has YouTube broadcast, skipping creation`);
        loggedAlreadyHasBroadcast.add(streamId);
      }
      return {
        success: true,
        rtmpUrl: stream.rtmp_url,
        streamKey: stream.stream_key,
        broadcastId: stream.youtube_broadcast_id,
        streamId: stream.youtube_stream_id,
        reused: true
      };
    }
  }

  const tagsArray = stream.youtube_tags ? stream.youtube_tags.split(',').map(t => t.trim()).filter(t => t) : [];

  const meta = await resolveBroadcastMetadata({
    user,
    channel: selectedChannel,
    title: stream.title,
    description: stream.youtube_description || ''
  });

  const broadcastSnippet = {
    title: meta.title,
    description: meta.description,
    scheduledStartTime: new Date().toISOString()
  };

  console.log(`[YouTubeService] Creating YouTube broadcast for stream ${streamId}`);

  let broadcastResponse;
  const broadcastData = {
    snippet: broadcastSnippet,
    contentDetails: {
      enableAutoStart: true,
      enableAutoStop: computeAutoStopEnabled(stream),
      monitorStream: {
        enableMonitorStream: false
      }
    },
    status: {
      privacyStatus: stream.youtube_privacy || 'unlisted',
      selfDeclaredMadeForKids: false
    }
  };

  broadcastResponse = await acquireBroadcast(youtube, {
    userId: stream.user_id,
    ownStreamId: stream.id,
    keyStreamId: stream.youtube_stream_id || null,
    matchTitles: [stream.title, meta.title],
    requestBody: broadcastData
  });

  const broadcast = broadcastResponse.broadcast;
  console.log(`[YouTubeService] ${broadcastResponse.reused ? 'Reused' : 'Created'} broadcast: ${broadcast.id}`);

  const adSettings = normalizeAdSettings(stream.youtube_ad_settings, stream.youtube_monetization);
  if (adSettings.enabled) {
    try {
      await syncBroadcastMonetization(youtube, broadcast.id, adSettings);
    } catch (monetizationError) {
      console.warn(`[YouTubeService] Failed to enable monetization for broadcast ${broadcast.id}. Continuing without monetization. Error: ${monetizationError.message}`);
      notificationService.notify('monetization_rejected', {
        title: 'YouTube rejected monetization settings',
        message: 'The stream continues WITHOUT ads. Check that the channel is in the Partner Program and eligible for live ads.',
        streamId, streamTitle: stream.title, channelName: selectedChannel.channel_name,
        error: monetizationError.response?.data?.error?.message || monetizationError.message
      });
      await Stream.update(streamId, {
        youtube_monetization: false,
        youtube_ad_settings: JSON.stringify({ ...adSettings, enabled: false })
      });
    }
  }

  if (tagsArray.length > 0 || stream.youtube_category) {
    try {
      const videoResponse = await youtube.videos.list({
        part: 'snippet',
        id: broadcast.id
      });

      if (videoResponse.data.items && videoResponse.data.items.length > 0) {
        const currentSnippet = videoResponse.data.items[0].snippet;
        await youtube.videos.update({
          part: 'snippet',
          requestBody: {
            id: broadcast.id,
            snippet: {
              title: meta.title,
              description: meta.description,
              categoryId: stream.youtube_category || '22',
              tags: tagsArray.length > 0 ? tagsArray : currentSnippet.tags,
              defaultLanguage: currentSnippet.defaultLanguage,
              defaultAudioLanguage: currentSnippet.defaultAudioLanguage
            }
          }
        });
      }
    } catch (updateError) {
      console.log('[YouTubeService] Note: Could not update video metadata:', updateError.message);
    }
  }

  await applyAiContentFlag(youtube, broadcast.id, stream.youtube_ai_content);

  // Optional: translate title/description into the selected languages.
  let targetLanguages = [];
  try {
    targetLanguages = stream.youtube_localizations ? JSON.parse(stream.youtube_localizations) : [];
  } catch (err) {
    targetLanguages = [];
  }
  if (Array.isArray(targetLanguages) && targetLanguages.length > 0) {
    try {
      await applyBroadcastLocalizations(youtube, broadcast.id, {
        user,
        title: stream.title,
        description: stream.youtube_description || '',
        sourceLanguage: stream.youtube_source_language || selectedChannel.source_language || 'en',
        targetLanguages,
        maxTitleLength: selectedChannel.max_title_length || 100
      });
    } catch (locError) {
      console.warn(`[YouTubeService] Could not apply localizations for broadcast ${broadcast.id}: ${locError.message}`);
      notificationService.notify('translation_failed', {
        title: 'Translation failed',
        streamId, streamTitle: stream.title, error: locError.response?.data?.error?.message || locError.message
      });
    }
  }

  if (stream.youtube_thumbnail) {
    try {
      const projectRoot = path.resolve(__dirname, '..');
      const thumbnailPath = path.join(projectRoot, 'public', stream.youtube_thumbnail);
      if (fs.existsSync(thumbnailPath)) {
        const thumbnailStream = fs.createReadStream(thumbnailPath);
        await youtube.thumbnails.set({
          videoId: broadcast.id,
          media: {
            mimeType: 'image/jpeg',
            body: thumbnailStream
          }
        });
        console.log(`[YouTubeService] Uploaded thumbnail for broadcast ${broadcast.id}`);
      }
    } catch (thumbError) {
      console.log('[YouTubeService] Note: Could not upload thumbnail:', thumbError.message);
    }
  }

  let keyStream;
  let rtmpUrl;
  let streamKey;
  try {
    keyStream = await resolveKeyStream(youtube, {
      userId: stream.user_id,
      channelId: stream.youtube_channel_id,
      name: stream.key_stream_name,
      fallbackTitle: stream.title,
      currentStreamId: stream.youtube_stream_id
    });

    await youtube.liveBroadcasts.bind({
      part: 'id,contentDetails',
      id: broadcast.id,
      streamId: keyStream.streamId
    });

    rtmpUrl = keyStream.rtmpUrl;
    streamKey = keyStream.streamKey;

    await Stream.update(streamId, {
      youtube_broadcast_id: broadcast.id,
      youtube_stream_id: keyStream.streamId,
      rtmp_url: rtmpUrl,
      stream_key: streamKey
    });
  } catch (attachError) {
    // The broadcast exists on YouTube but is not saved on the stream yet, so the
    // next start would create another one. Remove this one first.
    await discardUnusedBroadcast(youtube, broadcast.id, attachError.message);
    throw attachError;
  }

  console.log(`[YouTubeService] YouTube broadcast created successfully for stream ${streamId}`);

  return {
    success: true,
    broadcastId: broadcast.id,
    streamId: keyStream.streamId,
    rtmpUrl: rtmpUrl,
    streamKey: streamKey
  };
}

async function deleteYouTubeBroadcast(streamId) {
  try {
    loggedAlreadyHasBroadcast.delete(streamId);

    const stream = await Stream.findById(streamId);
    if (!stream || !stream.is_youtube_api || !stream.youtube_broadcast_id) {
      return { success: true, message: 'No YouTube broadcast to clean up' };
    }

    // Best-effort: tell YouTube the broadcast is actually done instead of just
    // abandoning it. A broadcast that never received real RTMP data (e.g. this
    // stream got killed within seconds of starting) never auto-transitions out
    // of "ready"/"testing" on its own, and a key stream that keeps getting bound
    // to broadcasts that are never cleanly closed out is exactly the kind of
    // thing that leaves its ingestion state looking stale in YouTube Studio.
    try {
      const { youtube } = await getYouTubeClientForStream(stream);
      const currentResp = await youtube.liveBroadcasts.list({
        part: 'id,status',
        id: stream.youtube_broadcast_id
      });
      const current = currentResp.data.items?.[0];
      const lifeCycleStatus = current?.status?.lifeCycleStatus || null;
      if (current && !['complete', 'revoked'].includes(lifeCycleStatus)) {
        await youtube.liveBroadcasts.transition({
          broadcastStatus: 'complete',
          id: stream.youtube_broadcast_id,
          part: 'id,status'
        });
        console.log(`[YouTubeService] Transitioned broadcast ${stream.youtube_broadcast_id} to complete`);
      }
    } catch (transitionError) {
      console.log(`Note: Could not transition broadcast ${stream.youtube_broadcast_id} to complete: ${transitionError.message}`);
    }

    await applyAfterEndPrivacy(stream, 'Live stopped');

    await Stream.update(streamId, {
      rtmp_url: '',
      stream_key: ''
    });

    console.log(`[YouTubeService] Cleared RTMP credentials for stream ${streamId} (broadcast ID kept for YouTube Studio access)`);

    return { success: true };
  } catch (error) {
    console.error('[YouTubeService] Error clearing YouTube broadcast data:', error);
    return { success: false, error: error.message };
  }
}

/**
 * Flips contentDetails.enableAutoStop on a live broadcast without touching anything
 * else on it (title, monetization, binding, ...). Used by the scheduler to turn
 * YouTube's own auto-stop back on once a scheduled stream is within
 * AUTO_STOP_LEAD_MS of its End Time. Best-effort: failures are logged and returned,
 * never thrown, since this runs from a background poll with no one to catch it.
 */
async function updateBroadcastAutoStop(streamId, enableAutoStop, baseUrl) {
  try {
    const stream = await Stream.findById(streamId);
    if (!stream || !stream.is_youtube_api || !stream.youtube_broadcast_id) {
      return { success: true, message: 'No YouTube broadcast to update' };
    }

    const { youtube } = await getYouTubeClientForStream(stream, baseUrl ? `${baseUrl}/auth/youtube/callback` : undefined);

    const currentResp = await youtube.liveBroadcasts.list({
      part: 'id,contentDetails,status',
      id: stream.youtube_broadcast_id
    });
    const currentBroadcast = currentResp.data.items?.[0];
    if (!currentBroadcast) {
      return { success: true, message: 'Broadcast no longer exists' };
    }

    const lifeCycleStatus = currentBroadcast.status?.lifeCycleStatus || null;
    if (['complete', 'revoked'].includes(lifeCycleStatus)) {
      return { success: true, message: `Broadcast already ${lifeCycleStatus}, nothing to update` };
    }

    const currentContentDetails = currentBroadcast.contentDetails || {};
    if (!!currentContentDetails.enableAutoStop === !!enableAutoStop) {
      return { success: true, message: 'Already set', changed: false };
    }

    await youtube.liveBroadcasts.update({
      part: 'id,contentDetails',
      requestBody: {
        id: stream.youtube_broadcast_id,
        contentDetails: {
          ...currentContentDetails,
          enableAutoStop: !!enableAutoStop
        }
      }
    });

    console.log(`[YouTubeService] Broadcast ${stream.youtube_broadcast_id} (stream ${streamId}) auto-stop set to ${!!enableAutoStop}`);
    return { success: true, changed: true };
  } catch (error) {
    try {
      const stream = await Stream.findById(streamId);
      const channel = stream?.youtube_channel_id ? await YoutubeChannel.findById(stream.youtube_channel_id) : null;
      await handleYouTubeAuthError(channel, error);
    } catch (e) { /* ignore */ }
    console.warn(`[YouTubeService] Could not update auto-stop for stream ${streamId}: ${error.message}`);
    return { success: false, error: error.message };
  }
}

module.exports = {
  createYouTubeBroadcast,
  deleteYouTubeBroadcast,
  updateBroadcastAutoStop,
  computeAutoStopEnabled,
  AUTO_STOP_LEAD_MS,
  getYouTubeOAuth2Client,
  getYouTubeClientForChannel,
  getYouTubeClientForStream,
  getBroadcastMonetization,
  syncBroadcastMonetization,
  saveLocalizations,
  discardUnusedBroadcast,
  acquireBroadcast,
  resolveBroadcastMetadata,
  applyAiContentFlag,
  applyAfterEndPrivacy,
  handleYouTubeAuthError,
  isInvalidGrantError,
  insertAdBreak,
  applyBroadcastLocalizations,
  resolveKeyStream
};
