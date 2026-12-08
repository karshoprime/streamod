/**
 * Languages supported by YouTube localizations (i18nLanguages list).
 * `code`      – the code YouTube expects in `localizations`
 * `name`      – display name
 * `translate` – the code to send to the translation provider when it differs
 *               from the YouTube code (Google Cloud Translation / OpenAI / Gemini)
 * `extended`  – extra metadata languages offered by YouTube Studio beyond the
 *               i18nLanguages list. If YouTube refuses one, the localizations
 *               are saved again without the extended languages.
 */
const YOUTUBE_LANGUAGES = [
  { code: 'af', name: 'Afrikaans' },
  { code: 'ak', name: 'Akan', extended: true },
  { code: 'sq', name: 'Albanian' },
  { code: 'am', name: 'Amharic' },
  { code: 'ar', name: 'Arabic' },
  { code: 'hy', name: 'Armenian' },
  { code: 'as', name: 'Assamese' },
  { code: 'ay', name: 'Aymara', extended: true },
  { code: 'az', name: 'Azerbaijani' },
  { code: 'eu', name: 'Basque' },
  { code: 'be', name: 'Belarusian' },
  { code: 'bn', name: 'Bengali' },
  { code: 'bho', name: 'Bhojpuri', extended: true },
  { code: 'bs', name: 'Bosnian' },
  { code: 'bg', name: 'Bulgarian' },
  { code: 'my', name: 'Burmese' },
  { code: 'ca', name: 'Catalan' },
  { code: 'ceb', name: 'Cebuano', extended: true },
  { code: 'ny', name: 'Chichewa', extended: true },
  { code: 'zh-HK', name: 'Chinese (Hong Kong)', translate: 'zh-TW' },
  { code: 'zh-CN', name: 'Chinese (Simplified)', translate: 'zh-CN' },
  { code: 'zh-TW', name: 'Chinese (Traditional)', translate: 'zh-TW' },
  { code: 'co', name: 'Corsican', extended: true },
  { code: 'hr', name: 'Croatian' },
  { code: 'cs', name: 'Czech' },
  { code: 'da', name: 'Danish' },
  { code: 'dv', name: 'Divehi', extended: true },
  { code: 'doi', name: 'Dogri', extended: true },
  { code: 'nl', name: 'Dutch' },
  { code: 'en', name: 'English' },
  { code: 'en-IN', name: 'English (India)', translate: 'en' },
  { code: 'en-GB', name: 'English (UK)', translate: 'en' },
  { code: 'eo', name: 'Esperanto', extended: true },
  { code: 'et', name: 'Estonian' },
  { code: 'ee', name: 'Ewe', extended: true },
  { code: 'fo', name: 'Faroese', extended: true },
  { code: 'fil', name: 'Filipino', translate: 'tl' },
  { code: 'fi', name: 'Finnish' },
  { code: 'fr', name: 'French' },
  { code: 'fr-CA', name: 'French (Canada)', translate: 'fr' },
  { code: 'gl', name: 'Galician' },
  { code: 'lg', name: 'Ganda', extended: true },
  { code: 'ka', name: 'Georgian' },
  { code: 'de', name: 'German' },
  { code: 'el', name: 'Greek' },
  { code: 'gn', name: 'Guarani', extended: true },
  { code: 'gu', name: 'Gujarati' },
  { code: 'ht', name: 'Haitian Creole', extended: true },
  { code: 'ha', name: 'Hausa', extended: true },
  { code: 'haw', name: 'Hawaiian', extended: true },
  { code: 'iw', name: 'Hebrew', translate: 'he' },
  { code: 'hi', name: 'Hindi' },
  { code: 'hmn', name: 'Hmong', extended: true },
  { code: 'hu', name: 'Hungarian' },
  { code: 'is', name: 'Icelandic' },
  { code: 'ig', name: 'Igbo', extended: true },
  { code: 'ilo', name: 'Ilocano', extended: true },
  { code: 'id', name: 'Indonesian' },
  { code: 'ga', name: 'Irish', extended: true },
  { code: 'it', name: 'Italian' },
  { code: 'ja', name: 'Japanese' },
  { code: 'jv', name: 'Javanese', extended: true },
  { code: 'kn', name: 'Kannada' },
  { code: 'kk', name: 'Kazakh' },
  { code: 'km', name: 'Khmer' },
  { code: 'rw', name: 'Kinyarwanda', extended: true },
  { code: 'ko', name: 'Korean' },
  { code: 'kri', name: 'Krio', extended: true },
  { code: 'ku', name: 'Kurdish', extended: true },
  { code: 'ckb', name: 'Kurdish (Sorani)', extended: true },
  { code: 'ky', name: 'Kyrgyz' },
  { code: 'lo', name: 'Lao' },
  { code: 'la', name: 'Latin', extended: true },
  { code: 'lv', name: 'Latvian' },
  { code: 'ln', name: 'Lingala', extended: true },
  { code: 'lt', name: 'Lithuanian' },
  { code: 'lb', name: 'Luxembourgish', extended: true },
  { code: 'mk', name: 'Macedonian' },
  { code: 'mai', name: 'Maithili', extended: true },
  { code: 'mg', name: 'Malagasy', extended: true },
  { code: 'ms', name: 'Malay' },
  { code: 'ml', name: 'Malayalam' },
  { code: 'mt', name: 'Maltese', extended: true },
  { code: 'mni-Mtei', name: 'Manipuri (Meitei)', extended: true },
  { code: 'mi', name: 'Maori', extended: true },
  { code: 'mr', name: 'Marathi' },
  { code: 'lus', name: 'Mizo', extended: true },
  { code: 'mn', name: 'Mongolian' },
  { code: 'ne', name: 'Nepali' },
  { code: 'no', name: 'Norwegian' },
  { code: 'or', name: 'Odia' },
  { code: 'om', name: 'Oromo', extended: true },
  { code: 'ps', name: 'Pashto', extended: true },
  { code: 'fa', name: 'Persian' },
  { code: 'pl', name: 'Polish' },
  { code: 'pt', name: 'Portuguese (Brazil)' },
  { code: 'pt-PT', name: 'Portuguese (Portugal)', translate: 'pt-PT' },
  { code: 'pa', name: 'Punjabi' },
  { code: 'qu', name: 'Quechua', extended: true },
  { code: 'ro', name: 'Romanian' },
  { code: 'ru', name: 'Russian' },
  { code: 'sm', name: 'Samoan', extended: true },
  { code: 'sa', name: 'Sanskrit', extended: true },
  { code: 'gd', name: 'Scottish Gaelic', extended: true },
  { code: 'sr', name: 'Serbian' },
  { code: 'sr-Latn', name: 'Serbian (Latin)', translate: 'sr' },
  { code: 'st', name: 'Sesotho', extended: true },
  { code: 'sn', name: 'Shona', extended: true },
  { code: 'sd', name: 'Sindhi', extended: true },
  { code: 'si', name: 'Sinhala' },
  { code: 'sk', name: 'Slovak' },
  { code: 'sl', name: 'Slovenian' },
  { code: 'so', name: 'Somali', extended: true },
  { code: 'es-419', name: 'Spanish (Latin America)', translate: 'es' },
  { code: 'es-MX', name: 'Spanish (Mexico)', translate: 'es', extended: true },
  { code: 'es', name: 'Spanish (Spain)' },
  { code: 'es-US', name: 'Spanish (US)', translate: 'es' },
  { code: 'su', name: 'Sundanese', extended: true },
  { code: 'sw', name: 'Swahili' },
  { code: 'sv', name: 'Swedish' },
  { code: 'tg', name: 'Tajik', extended: true },
  { code: 'ta', name: 'Tamil' },
  { code: 'tt', name: 'Tatar', extended: true },
  { code: 'te', name: 'Telugu' },
  { code: 'th', name: 'Thai' },
  { code: 'bo', name: 'Tibetan', extended: true },
  { code: 'ti', name: 'Tigrinya', extended: true },
  { code: 'ts', name: 'Tsonga', extended: true },
  { code: 'tn', name: 'Tswana', extended: true },
  { code: 'tr', name: 'Turkish' },
  { code: 'tk', name: 'Turkmen', extended: true },
  { code: 'uk', name: 'Ukrainian' },
  { code: 'ur', name: 'Urdu' },
  { code: 'ug', name: 'Uyghur', extended: true },
  { code: 'uz', name: 'Uzbek' },
  { code: 'vi', name: 'Vietnamese' },
  { code: 'cy', name: 'Welsh', extended: true },
  { code: 'fy', name: 'Western Frisian', extended: true },
  { code: 'xh', name: 'Xhosa', extended: true },
  { code: 'yi', name: 'Yiddish', extended: true },
  { code: 'yo', name: 'Yoruba', extended: true },
  { code: 'zu', name: 'Zulu' }
];

/**
 * Handy presets shown in the UI. Order matters (shown as buttons).
 */
const LANGUAGE_PRESETS = [
  {
    // Filled per user from their starred languages (see presetsForFavorites).
    key: 'favorites',
    name: '★ Favorites',
    codes: []
  },
  {
    key: 'asia',
    name: 'Asia',
    codes: ['id', 'ms', 'th', 'vi', 'fil', 'ja', 'ko', 'zh-CN', 'zh-TW', 'hi', 'bn', 'ta', 'te', 'ur']
  },
  {
    key: 'europe',
    name: 'Europe',
    codes: ['en', 'de', 'fr', 'es', 'it', 'pt-PT', 'nl', 'pl', 'sv', 'da', 'no', 'fi', 'cs', 'ro', 'hu', 'el', 'uk', 'ru', 'tr']
  },
  {
    key: 'americas',
    name: 'Americas',
    codes: ['en', 'es-419', 'pt', 'fr-CA']
  },
  {
    key: 'all',
    name: 'All languages',
    codes: YOUTUBE_LANGUAGES.map(l => l.code)
  }
];

const LANGUAGE_MAP = new Map(YOUTUBE_LANGUAGES.map(l => [l.code, l]));

/** The presets with the user's starred languages put into "Favorites". */
function presetsForFavorites(favorites) {
  const codes = sanitizeLanguageList(favorites || []);
  return LANGUAGE_PRESETS.map(p => (p.key === 'favorites' ? { ...p, codes } : p));
}

function isExtendedLanguage(code) {
  const lang = LANGUAGE_MAP.get(code);
  return !!(lang && lang.extended);
}

function isValidLanguage(code) {
  return LANGUAGE_MAP.has(code);
}

function getTranslateCode(code) {
  const lang = LANGUAGE_MAP.get(code);
  if (!lang) return code;
  return lang.translate || lang.code;
}

function getLanguageName(code) {
  const lang = LANGUAGE_MAP.get(code);
  return lang ? lang.name : code;
}

function sanitizeLanguageList(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter(code => typeof code === 'string' && isValidLanguage(code)))];
}

module.exports = {
  YOUTUBE_LANGUAGES,
  LANGUAGE_PRESETS,
  isValidLanguage,
  isExtendedLanguage,
  presetsForFavorites,
  getTranslateCode,
  getLanguageName,
  sanitizeLanguageList
};
