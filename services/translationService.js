const axios = require('axios');
const crypto = require('crypto');
const { getTranslateCode, sanitizeLanguageList } = require('../config/youtubeLanguages');

const YOUTUBE_TITLE_LIMIT = 100;
const YOUTUBE_DESCRIPTION_LIMIT = 5000;

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanTerms(terms) {
  return [...new Set((Array.isArray(terms) ? terms : [])
    .map(t => String(t || '').trim())
    .filter(t => t.length >= 2))]
    .sort((a, b) => b.length - a.length);
}

/**
 * Brings a translated title under `limit` characters while keeping its meaning:
 * drops trailing " | … / - … / • …" parts first (the usual YouTube "main title |
 * extra keywords" layout), then trailing hashtags, then cuts at a word boundary.
 * Never adds an ellipsis.
 */
function fitTitle(text, limit) {
  let title = String(text || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
  if (title.length <= limit) return title;

  const separators = /\s+(?:\||•|·|-|–|—|~|:)\s+/g;
  let parts = title.split(separators).filter(Boolean);
  while (parts.length > 1 && title.length > limit) {
    // Re-split on the original string so the separators that stay are kept.
    const matches = [...title.matchAll(separators)];
    const last = matches[matches.length - 1];
    if (!last) break;
    title = title.slice(0, last.index).trim();
    parts = title.split(separators).filter(Boolean);
  }
  if (title.length <= limit) return title;

  while (/\s#\S+$/.test(title) && title.length > limit) {
    title = title.replace(/\s#\S+$/, '').trim();
  }
  if (title.length <= limit) return title;

  const cut = title.slice(0, limit);
  const lastSpace = cut.lastIndexOf(' ');
  title = (lastSpace > limit * 0.6 ? cut.slice(0, lastSpace) : cut).trim();
  return title.replace(/[\s,;:|•\-–—]+$/, '').trim();
}

function truncate(text, limit) {
  if (!text) return '';
  const clean = String(text).replace(/[<>]/g, '');
  if (clean.length <= limit) return clean;
  // Cut on a word boundary when possible, then add an ellipsis.
  const cut = clean.slice(0, limit - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > limit * 0.6 ? cut.slice(0, lastSpace) : cut).trim() + '…';
}

/* ------------------------------------------------------------------ */
/* Translation cache                                                    */
/* ------------------------------------------------------------------ */
// Every new broadcast used to translate its whole title + description into
// every selected language again, although rotations and repeating streams send
// the exact same text every day. Results are now saved and reused, so only new
// or changed text reaches the paid translation API.

function getDb() {
  try {
    return require('../db/database').db;
  } catch (err) {
    return null;
  }
}

function cacheKey({ provider, model, sourceLanguage, targetLanguage, titleLimit, title, description }) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([provider, model || '', sourceLanguage || '', targetLanguage, titleLimit, title || '', description || '']))
    .digest('hex');
}

function cacheGet(key) {
  const db = getDb();
  if (!db) return Promise.resolve(null);
  return new Promise(resolve => {
    db.get('SELECT title, description FROM translation_cache WHERE cache_key = ?', [key], (err, row) => {
      resolve(err ? null : row || null);
    });
  });
}

function cachePut(key, targetLanguage, value) {
  const db = getDb();
  if (!db) return Promise.resolve();
  return new Promise(resolve => {
    db.run(
      'INSERT OR REPLACE INTO translation_cache (cache_key, target_language, title, description) VALUES (?, ?, ?, ?)',
      [key, targetLanguage, value.title, value.description],
      () => resolve()
    );
  });
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/* ------------------------------------------------------------------ */
/* Google Cloud Translation API (v2, API key)                          */
/* ------------------------------------------------------------------ */

function escapeHtml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function decodeHtml(text) {
  return String(text)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');
}

// Wraps protected names in <span translate="no"> so Google leaves them as is.
function toProtectedHtml(text, terms) {
  let html = escapeHtml(text || '');
  for (const term of terms) {
    const re = new RegExp(escapeRegExp(escapeHtml(term)), 'g');
    html = html.replace(re, `<span translate="no">${escapeHtml(term)}</span>`);
  }
  return html.replace(/\r?\n/g, '<br>');
}

function fromProtectedHtml(html) {
  return decodeHtml(
    String(html || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/?span[^>]*>/gi, '')
  ).replace(/[ \t]+\n/g, '\n');
}

async function translateWithGoogle({ apiKey, title, description, sourceLanguage, targetLanguage, protectedTerms = [] }) {
  const url = `https://translation.googleapis.com/language/translate/v2?key=${encodeURIComponent(apiKey)}`;
  const useHtml = protectedTerms.length > 0;

  const q = [useHtml ? toProtectedHtml(title, protectedTerms) : (title || '')];
  if (description) q.push(useHtml ? toProtectedHtml(description, protectedTerms) : description);

  const body = {
    q,
    target: getTranslateCode(targetLanguage),
    format: useHtml ? 'html' : 'text'
  };

  const source = getTranslateCode(sourceLanguage);
  if (source) body.source = source;

  const response = await axios.post(url, body, { timeout: 30000 });
  const translations = response.data?.data?.translations || [];

  const read = (t) => (useHtml ? fromProtectedHtml(t || '') : (t || ''));
  return {
    title: read(translations[0]?.translatedText),
    description: description ? read(translations[1]?.translatedText) : ''
  };
}

/* ------------------------------------------------------------------ */
/* LLM providers (OpenAI / Gemini)                                     */
/* ------------------------------------------------------------------ */

async function translateWithOpenAI({ apiKey, model, prompt }) {
  const response = await axios.post(
    'https://api.openai.com/v1/chat/completions',
    {
      model: model || 'gpt-4o-mini',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.7
    },
    {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      timeout: 60000
    }
  );

  return response.data.choices[0].message.content;
}

async function translateWithClaude({ apiKey, model, prompt }) {
  const response = await axios.post(
    'https://api.anthropic.com/v1/messages',
    {
      model: model || 'claude-haiku-5-5',
      max_tokens: 4096,
      messages: [{ role: 'user', content: prompt }]
    },
    {
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      },
      timeout: 60000
    }
  );

  return (response.data?.content || [])
    .filter(part => part.type === 'text')
    .map(part => part.text)
    .join('');
}

async function translateWithGemini({ apiKey, model, prompt }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model || 'gemini-2.5-flash'}:generateContent?key=${apiKey}`;

  const response = await axios.post(url, {
    contents: [{ parts: [{ text: prompt }] }]
  }, { timeout: 60000 });

  return response.data.candidates?.[0]?.content?.parts?.[0]?.text || '';
}

function buildPrompt({ title, description, sourceLanguage, targetLanguages, maxTitleLength, protectedTerms = [] }) {
  const keep = protectedTerms.length
    ? `\n- NEVER translate, transliterate or change these names, keep them exactly as written: ${protectedTerms.map(t => `"${t}"`).join(', ')}`
    : '';
  return `
Translate the following YouTube metadata.

Rules:
- Keep meaning natural and human
- Title MUST be <= ${maxTitleLength} characters
- If too long → rewrite shorter but keep meaning
- Keep emojis in the title and description
- Keep line breaks, hashtags and URLs in the description${keep}
- Output JSON only, keys are exactly the target language codes given

Source Language: ${sourceLanguage}
Target Languages: ${targetLanguages.join(', ')}

Title: ${title}
Description: ${description}

Output format:
{
  "${targetLanguages[0]}": { "title": "...", "description": "..." }
}
`;
}

function parseLlmJson(raw) {
  let cleaned = String(raw || '').trim();
  if (cleaned.startsWith('```json')) {
    cleaned = cleaned.replace(/^```json\s*/i, '').replace(/\s*```$/, '');
  } else if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```\s*/i, '').replace(/\s*```$/, '');
  }
  try {
    return JSON.parse(cleaned);
  } catch (err) {
    console.error('[AI] Failed parsing JSON:', raw);
    return {};
  }
}

async function callLlm(user, prompt) {
  if (user.ai_provider === 'gemini') {
    return translateWithGemini({ apiKey: user.ai_api_key, model: user.ai_model, prompt });
  }
  if (user.ai_provider === 'claude') {
    return translateWithClaude({ apiKey: user.ai_api_key, model: user.ai_model, prompt });
  }
  return translateWithOpenAI({ apiKey: user.ai_api_key, model: user.ai_model, prompt });
}

/**
 * Asks the LLM to rewrite an over-long translated title so it fits, without
 * changing its meaning. Returns null when it cannot.
 */
async function shortenTitleWithLlm({ user, title, language, maxTitleLength, protectedTerms }) {
  const keep = protectedTerms.length
    ? ` Keep these names exactly as written: ${protectedTerms.map(t => `"${t}"`).join(', ')}.`
    : '';
  const prompt = `Rewrite this YouTube title in the same language (${language}) so it is at most ${maxTitleLength - 5} characters long. Keep the same meaning and keep its emojis; drop only filler words or less important extra keywords.${keep} Reply with the new title only, no quotes, no explanation.

Title: ${title}`;
  try {
    const raw = await callLlm(user, prompt);
    const shorter = String(raw || '').split('\n').map(l => l.trim()).find(Boolean) || '';
    return shorter.replace(/^["'“”]+|["'“”]+$/g, '').trim() || null;
  } catch (err) {
    console.warn(`[Translate] Could not shorten ${language} title: ${err.response?.data?.error?.message || err.message}`);
    return null;
  }
}

/**
 * Writes a fresh wording of a live's title + description, so a channel's lives
 * don't all carry identical metadata. Same meaning and language; links,
 * hashtags, timestamps and protected names untouched. Returns null on failure.
 */
async function varyMetadata({ user, title, description = '', avoidTitles = [], protectedTerms = [], maxTitleLength = YOUTUBE_TITLE_LIMIT }) {
  if (!user || !user.ai_api_key || !user.ai_provider || user.ai_provider === 'google' || !title) return null;
  const limit = Math.min(parseInt(maxTitleLength, 10) || YOUTUBE_TITLE_LIMIT, YOUTUBE_TITLE_LIMIT);
  const terms = cleanTerms(protectedTerms);
  const keep = terms.length ? `\n- Keep these names exactly as written: ${terms.map(t => `"${t}"`).join(', ')}.` : '';
  const avoid = avoidTitles.filter(Boolean).slice(0, 15);
  const prompt = `You rewrite the metadata of a YouTube livestream so each new live has its own natural wording.

Rules:
- Same language as the original, same meaning, same topic. Do not invent facts.
- Do NOT add new keywords, keyword lists or repeated words. Fewer repeated keywords is better.
- Title: at most ${limit - 5} characters, natural sentence or phrase; keep the original's emoji style.
- Description: rephrase the sentences, but keep every link, @mention, #hashtag, timestamp and line structure unchanged. If the description is empty, return it empty.${keep}${avoid.length ? `\n- The title must clearly differ from these recent titles:\n${avoid.map(t => `  * ${t}`).join('\n')}` : ''}

Reply with JSON only: {"title": "...", "description": "..."}

Original title: ${title}
Original description:
${description}`;
  try {
    const parsed = parseLlmJson(await callLlm(user, prompt));
    const newTitle = String(parsed?.title || '').trim();
    if (!newTitle) return null;
    return {
      title: fitTitle(newTitle, limit),
      description: description ? String(parsed?.description || '').trim() || description : ''
    };
  } catch (err) {
    console.warn(`[Translate] Could not vary metadata: ${err.response?.data?.error?.message || err.message}`);
    return null;
  }
}

async function translateWithLlm({ user, title, description, sourceLanguage, targetLanguages, maxTitleLength, protectedTerms }) {
  const prompt = buildPrompt({ title, description, sourceLanguage, targetLanguages, maxTitleLength, protectedTerms });
  return parseLlmJson(await callLlm(user, prompt));
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

/**
 * Translates title + description into every language in `targetLanguages`.
 * Returns `{ [youtubeLanguageCode]: { title, description } }` – ready to be
 * sent to `videos.update` as `localizations`. Languages that fail are skipped.
 */
async function translateMetadata({
  title,
  description = '',
  sourceLanguage = 'en',
  targetLanguages = [],
  maxTitleLength = YOUTUBE_TITLE_LIMIT,
  user,
  onProgress,
  protectedTerms = []
}) {
  const languages = sanitizeLanguageList(targetLanguages).filter(code => code !== sourceLanguage);
  const terms = cleanTerms(protectedTerms);
  const result = {};

  if (!user || !user.ai_api_key) {
    console.warn('[Translate] No translation API key configured');
    return result;
  }
  if (!languages.length || !title) return result;

  const titleLimit = Math.min(parseInt(maxTitleLength, 10) || YOUTUBE_TITLE_LIMIT, YOUTUBE_TITLE_LIMIT);
  const provider = user.ai_provider || 'openai';
  const model = provider === 'google' ? '' : (user.ai_model || '');
  let cacheHits = 0;
  let charsSent = 0;
  let paidCalls = 0;

  for (let i = 0; i < languages.length; i++) {
    const lang = languages[i];
    const key = cacheKey({ provider, model: `${model}|v2|${terms.join('\u0001')}`, sourceLanguage, targetLanguage: lang, titleLimit, title, description });
    const cached = await cacheGet(key);
    if (cached && cached.title) {
      result[lang] = { title: cached.title, description: cached.description || '' };
      cacheHits++;
      if (typeof onProgress === 'function') {
        onProgress({ index: i + 1, total: languages.length, language: lang, ok: true, cached: true });
      }
      continue;
    }

    try {
      let translated;
      paidCalls++;
      charsSent += String(title || '').length + String(description || '').length;

      if (provider === 'google') {
        translated = await translateWithGoogle({
          apiKey: user.ai_api_key,
          title,
          description,
          sourceLanguage,
          targetLanguage: lang,
          protectedTerms: terms
        });
      } else {
        // LLMs are rate limited – pace the calls a little.
        if (i > 0) await sleep(1500);
        const parsed = await translateWithLlm({
          user,
          title,
          description,
          sourceLanguage,
          targetLanguages: [lang],
          maxTitleLength: titleLimit,
          protectedTerms: terms
        });
        translated = parsed[lang] || parsed[getTranslateCode(lang)] || null;

        if (translated && translated.title && String(translated.title).length > titleLimit) {
          const shorter = await shortenTitleWithLlm({ user, title: translated.title, language: lang, maxTitleLength: titleLimit, protectedTerms: terms });
          if (shorter && shorter.length <= titleLimit) {
            console.log(`[Translate] ${lang} title shortened ${String(translated.title).length} → ${shorter.length} chars`);
            translated.title = shorter;
          }
        }
      }

      if (translated && translated.title) {
        if (String(translated.title).length > titleLimit) {
          const fitted = fitTitle(translated.title, titleLimit);
          console.log(`[Translate] ${lang} title trimmed ${String(translated.title).length} → ${fitted.length} chars`);
          translated.title = fitted;
        }
        result[lang] = {
          title: fitTitle(translated.title, titleLimit),
          description: truncate(translated.description || '', YOUTUBE_DESCRIPTION_LIMIT)
        };
        await cachePut(key, lang, result[lang]);
      } else {
        console.warn(`[Translate] Empty result for ${lang}`);
      }
    } catch (err) {
      const detail = err.response?.data?.error?.message || err.message;
      console.error(`[Translate] Failed for ${lang}: ${detail}`);
    }

    if (typeof onProgress === 'function') {
      onProgress({ index: i + 1, total: languages.length, language: lang, ok: !!result[lang] });
    }
  }

  console.log(`[Translate] "${String(title).slice(0, 40)}": ${languages.length} language(s), ${cacheHits} from cache, ${paidCalls} sent to ${provider} (~${charsSent} chars)`);
  return result;
}

/**
 * Backwards compatible wrapper used by older code paths.
 */
async function buildLocalizedMetadata({ title, description, sourceLanguage, targetLanguages, maxTitleLength, user }) {
  return translateMetadata({ title, description, sourceLanguage, targetLanguages, maxTitleLength, user });
}

/**
 * Quick connectivity test for the configured provider (used by Settings → Test).
 */
async function testTranslationProvider(user) {
  const result = await translateMetadata({
    title: 'Hello world',
    description: '',
    sourceLanguage: 'en',
    targetLanguages: ['id'],
    user
  });
  if (!result.id) throw new Error('Provider returned no translation');
  return result.id.title;
}

module.exports = {
  varyMetadata,
  fitTitle,
  translateMetadata,
  buildLocalizedMetadata,
  testTranslationProvider,
  YOUTUBE_TITLE_LIMIT
};
