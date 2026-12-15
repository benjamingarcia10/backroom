/**
 * The colour at the top of the app in light mode: `--color-chrome-solid` in
 * tokens.css, and theme-color in index.html. The manifest gives it to Android
 * for the installed app's splash screen and title bar.
 * `test/commands/install.test.ts` keeps the three in step.
 */
export const CHROME_LIGHT = '#f6f6f3'

/** The home screen icons in public/, drawn by `scripts/icons.ts`. */
export const MANIFEST_ICONS = [
  { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
  { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
] as const

export const APPLE_TOUCH_ICON = '/icons/apple-touch-icon.png'
