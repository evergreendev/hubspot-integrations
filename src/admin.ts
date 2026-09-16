import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import { parseSettings, readSettings, saveSettings, syncCategories, syncStatus } from './category-sync'

function equal(left: string, right: string): boolean {
  return timingSafeEqual(createHash('sha256').update(left).digest(), createHash('sha256').update(right).digest())
}
function escape(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!))
}
function csrfToken(): string {
  return createHmac('sha256', process.env.ADMIN_PASSWORD!).update('category-sync-admin').digest('hex')
}

export const adminRouter = Router()
adminRouter.use('/admin', (req, res, next) => {
  res.set('Cache-Control', 'no-store')
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'")
  const password = process.env.ADMIN_PASSWORD
  if (!password) { res.status(503).send('Set ADMIN_PASSWORD to enable the admin page.'); return }
  const header = req.get('authorization') || ''
  const credentials = header.startsWith('Basic ') ? Buffer.from(header.slice(6), 'base64').toString('utf8') : ''
  if (!equal(credentials, `${process.env.ADMIN_USERNAME || 'admin'}:${password}`)) {
    res.set('WWW-Authenticate', 'Basic realm="Category admin", charset="UTF-8"').status(401).send('Admin sign-in required.')
    return
  }
  if (req.method === 'POST' && !equal(String(req.body?.csrf || ''), csrfToken())) {
    res.status(403).send('Invalid form token. Reload the admin page and try again.'); return
  }
  next()
})

adminRouter.get('/admin', async (req, res) => {
  try {
    const settings = await readSettings()
    const message = req.query.saved === '1' ? 'Settings saved. Use Sync now or schedule the cron endpoint.' : req.query.synced === '1' ? 'Sheet updated successfully.' : ''
    const token = `<input type="hidden" name="csrf" value="${csrfToken()}">`
    res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Category sheet admin</title>
    <style>*{box-sizing:border-box}body{font:16px/1.6 Arial,sans-serif;color:#273136;background:#f7f7f5;margin:0}main{max-width:760px;margin:48px auto;padding:24px}h1{font:40px Georgia,serif}section{background:white;padding:24px;margin:20px 0;border:1px solid #d8dedf;border-radius:8px}label{display:block;font-weight:bold;margin-top:16px}input{width:100%;padding:12px;border:1px solid #b8c0c3;border-radius:4px;font:inherit}button{background:#3d4a50;color:white;border:0;padding:12px 20px;margin-top:20px;cursor:pointer;font:inherit}code{overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere}.status{border-left:3px solid #a88750;padding:12px}small{display:block;color:#59676d}</style></head>
    <body><main><h1>Category sheet</h1><p>Keep Google Sheets up to date with every HubSpot category and its claimed or unclaimed status.</p>
    ${message ? `<p class="status" role="status">${escape(message)}</p>` : ''}
    <section><h2>Destination</h2><p>Share the spreadsheet with your Google service account as an Editor. Use a dedicated tab: each sync replaces columns A and B, including the header.</p>
    <form method="post" action="/admin/settings">${token}<label for="spreadsheet">Google Sheets URL or ID</label><input id="spreadsheet" name="spreadsheet" required value="${escape(settings?.spreadsheetId || '')}" placeholder="https://docs.google.com/spreadsheets/d/.../edit">
    <label for="sheetId">Sheet tab ID (gid)</label><input id="sheetId" name="sheetId" required inputmode="numeric" pattern="[0-9]+" value="${settings?.sheetId ?? 0}"><small>Open the destination tab and copy the number after gid= in its URL, often 0.</small><button>Save settings</button></form></section>
    <section><h2>Sync status</h2><p>Last successful sync: ${escape(syncStatus.lastSuccess || 'None since server startup')}${syncStatus.categoryCount !== undefined ? ` (${syncStatus.categoryCount} categories)` : ''}</p>
    ${syncStatus.lastError ? `<p class="status">${escape(syncStatus.lastError)}</p>` : ''}
    <form method="post" action="/admin/sync">${token}<button ${settings ? '' : 'disabled'}>Sync now</button></form></section>
    <section><h2>Update every 15 minutes</h2><p>Configure your cron service to POST to <code>/cron/categories</code> with an <code>Authorization: Bearer YOUR_CRON_SECRET</code> header.</p><pre>*/15 * * * * curl --fail --silent --show-error --max-time 840 -X POST -H "Authorization: Bearer YOUR_CRON_SECRET" https://YOUR_DOMAIN/cron/categories</pre><p>The schedule runs in your cron service. Set CRON_SECRET on the server before enabling it.</p></section></main></body></html>`)
  } catch { res.status(500).send('Unable to read category sync settings. Check the settings file on the server.') }
})

adminRouter.post('/admin/settings', async (req, res) => {
  try {
    const settings = parseSettings(String(req.body?.spreadsheet || ''), String(req.body?.sheetId || '').trim())
    await saveSettings(settings)
    res.redirect(303, '/admin?saved=1')
  } catch (error) { res.status(400).type('text').send(error instanceof Error ? error.message : 'Unable to save settings.') }
})
adminRouter.post('/admin/sync', async (_req, res) => {
  try { await syncCategories(); res.redirect(303, '/admin?synced=1') }
  catch (error) { res.status(500).type('text').send(error instanceof Error ? error.message : 'Sync failed.') }
})
adminRouter.post('/cron/categories', async (req, res) => {
  const secret = process.env.CRON_SECRET
  if (!secret) { res.status(503).json({ error: 'Cron sync is not configured.' }); return }
  if (!equal(req.get('authorization') || '', `Bearer ${secret}`)) { res.status(401).json({ error: 'Unauthorized' }); return }
  try { res.json(await syncCategories()) }
  catch (error) { res.status(500).json({ error: error instanceof Error ? error.message : 'Sync failed.' }) }
})
