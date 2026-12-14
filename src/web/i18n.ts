import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';
import zhCN from './locales/zh-CN.json';

export type AppLocale = 'en' | 'zh-CN';

export const SUPPORTED_LOCALES: readonly AppLocale[] = ['en', 'zh-CN'] as const;
export const LOCALE_STORAGE_KEY = 'guidediff.locale';

/**
 * Normalize raw locale strings (e.g. "zh", "zh-Hans", "zh-TW", "en-US") into a supported AppLocale.
 * Returns null when the input is empty or not in the supported language families.
 */
export function normalizeLocale(raw: string | null | undefined): AppLocale | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase().replace(/_/g, '-');
  if (!cleaned) return null;
  if (cleaned === 'zh' || cleaned.startsWith('zh-')) {
    return 'zh-CN';
  }
  if (cleaned === 'en' || cleaned.startsWith('en-')) {
    return 'en';
  }
  return null;
}

export interface LocaleDetectionEnv {
  search?: string;
  storageValue?: string | null;
  browserLanguages?: readonly (string | null | undefined)[];
}

/**
 * Resolve initial UI locale with priority:
 * 1. URL query parameter (?lang=en | ?lang=zh-CN)
 * 2. Persisted localStorage preference (guidediff.locale)
 * 3. Browser language preferences (zh* -> zh-CN, en* -> en)
 * 4. Fallback to 'en'
 */
export function resolveInitialLocale(env?: LocaleDetectionEnv): AppLocale {
  const search =
    env?.search !== undefined
      ? env.search
      : typeof window !== 'undefined'
        ? window.location.search
        : '';

  if (search) {
    try {
      const param = new URLSearchParams(search).get('lang');
      const fromUrl = normalizeLocale(param);
      if (fromUrl) return fromUrl;
    } catch {
      // Ignore malformed query strings
    }
  }

  let storageValue = env?.storageValue;
  if (storageValue === undefined && typeof window !== 'undefined') {
    try {
      storageValue = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    } catch {
      storageValue = null;
    }
  }
  const fromStorage = normalizeLocale(storageValue);
  if (fromStorage) return fromStorage;

  const browserLanguages =
    env?.browserLanguages !== undefined
      ? env.browserLanguages
      : typeof navigator !== 'undefined'
        ? navigator.languages?.length
          ? navigator.languages
          : [navigator.language]
        : [];

  for (const lang of browserLanguages) {
    const normalized = normalizeLocale(lang);
    if (normalized) return normalized;
  }

  return 'en';
}

function syncDocumentLang(lng: string): void {
  if (typeof document === 'undefined') return;
  const normalized = normalizeLocale(lng) ?? 'en';
  document.documentElement.lang = normalized;
}

export const resources = {
  en: { translation: en },
  'zh-CN': { translation: zhCN },
} as const;

const initialLocale = resolveInitialLocale();

if (!i18n.isInitialized) {
  void i18n.use(initReactI18next).init({
    resources,
    lng: initialLocale,
    fallbackLng: 'en',
    supportedLngs: ['en', 'zh-CN'],
    load: 'currentOnly',
    interpolation: {
      escapeValue: false,
    },
    react: {
      useSuspense: false,
    },
  });
}

syncDocumentLang(i18n.language || initialLocale);
i18n.on('languageChanged', syncDocumentLang);

export function getActiveLocale(): AppLocale {
  return normalizeLocale(i18n.resolvedLanguage || i18n.language) ?? 'en';
}

export function setAppLocale(locale: AppLocale): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // Ignore storage quota / private mode failures
    }
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('lang')) {
        url.searchParams.set('lang', locale);
        window.history.replaceState(null, '', url.toString());
      }
    } catch {
      // Ignore history restrictions
    }
  }
  void i18n.changeLanguage(locale);
  syncDocumentLang(locale);
}

export default i18n;
