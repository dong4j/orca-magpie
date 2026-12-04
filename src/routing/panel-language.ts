/** Resolve the loaded Orca frame's language for the adapter and the Magpie UI. */
export const panelLanguage = /^zh(?:-|$)/i.test(window.orca.locale) ? 'zh' : 'en'

/** Chinese variants share the same copy, and English is the fallback for all other locales. */
export function copy(en: string, zh: string): string {
  return panelLanguage === 'zh' ? zh : en
}
