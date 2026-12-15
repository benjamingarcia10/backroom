import { CHROME_LIGHT, MANIFEST_ICONS } from '../../shared/appearance.ts'
import { router } from '../app.ts'
import { allow } from '../auth/guard.ts'
import { database } from '../db/client.ts'
import { business } from '../db/schema.ts'

/** The product's own name, until the wizard has stored the business's. */
const UNNAMED = 'Backroom'

/**
 * The web app manifest, named after the business, so the app installs to a
 * home screen under the shop's own name and opens without browser controls.
 * Public, because the browser fetches it without the session cookie.
 */
export const manifest = router().get('/', allow({ public: true }), async (c) => {
  const row = await database(c.env).select({ name: business.name }).from(business).get()
  const name = row?.name ?? UNNAMED
  const body = {
    id: '/',
    name,
    short_name: name,
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: CHROME_LIGHT,
    theme_color: CHROME_LIGHT,
    icons: MANIFEST_ICONS,
  }
  return c.body(JSON.stringify(body), 200, { 'content-type': 'application/manifest+json', 'cache-control': 'no-cache' })
})
