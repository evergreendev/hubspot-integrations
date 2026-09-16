import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { GoogleAuth } from 'google-auth-library'
import { getCategoryStatuses } from './hubspot'

export type SyncSettings = { spreadsheetId: string; sheetId: number }
const settingsPath = () => resolve(process.env.CATEGORY_SYNC_SETTINGS_FILE || 'data/category-sync.json')
const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/spreadsheets'] })
let busy = false
export const syncStatus: { lastSuccess?: string; categoryCount?: number; lastError?: string } = {}

export function parseSettings(input: string, tabId: string): SyncSettings {
  let spreadsheetId = input.trim()
  if (spreadsheetId.startsWith('https://')) {
    const url = new URL(spreadsheetId)
    const match = url.pathname.match(/^\/spreadsheets\/d\/([\w-]+)/)
    if (url.hostname !== 'docs.google.com' || !match) throw new Error('Enter a Google Sheets URL or spreadsheet ID.')
    spreadsheetId = match[1]
  }
  if (!/^[\w-]+$/.test(spreadsheetId)) throw new Error('Enter a Google Sheets URL or spreadsheet ID.')
  if (!/^\d+$/.test(tabId) || !Number.isSafeInteger(Number(tabId))) throw new Error('Enter a numeric sheet tab ID (gid).')
  return { spreadsheetId, sheetId: Number(tabId) }
}

export async function readSettings(): Promise<SyncSettings | undefined> {
  try {
    const data = JSON.parse(await readFile(settingsPath(), 'utf8'))
    return parseSettings(data.spreadsheetId, String(data.sheetId))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

async function exclusive<T>(work: () => Promise<T>): Promise<T> {
  if (busy) throw new Error('A sync or settings update is already running. Try again shortly.')
  busy = true
  try { return await work() } finally { busy = false }
}

export async function saveSettings(settings: SyncSettings): Promise<void> {
  await exclusive(async () => {
    const path = settingsPath()
    await mkdir(dirname(path), { recursive: true })
    await writeFile(`${path}.tmp`, JSON.stringify(settings, null, 2), { mode: 0o600 })
    await rename(`${path}.tmp`, path)
  })
}

export async function syncCategories(): Promise<{ categoryCount: number; syncedAt: string }> {
  return exclusive(async () => {
    try {
      const settings = await readSettings()
      if (!settings) throw new Error('Save a destination sheet on the admin page first.')
      // Finish reading HubSpot before touching the sheet, including when HubSpot fails.
      const categories = await getCategoryStatuses()
      const client = await auth.getClient()
      const url = `https://sheets.googleapis.com/v4/spreadsheets/${settings.spreadsheetId}`
      const metadata = await client.request<{ sheets: { properties: {
        sheetId: number; sheetType: string; gridProperties?: { rowCount: number; columnCount: number }
      } }[] }>({ url, params: { fields: 'sheets.properties' }, timeout: 30000 })
      const tab = metadata.data.sheets.find((sheet) => sheet.properties.sheetId === settings.sheetId)?.properties
      if (!tab?.gridProperties || tab.sheetType !== 'GRID') throw new Error('Sheet tab not found or is not a regular grid. Check its gid.')
      const values = [['Category', 'Status'], ...categories.map((category) => [category.category, category.claimed ? 'Claimed' : 'Unclaimed'])]
      const requests: object[] = []
      if (values.length > tab.gridProperties.rowCount) requests.push({ appendDimension: { sheetId: settings.sheetId, dimension: 'ROWS', length: values.length - tab.gridProperties.rowCount } })
      if (tab.gridProperties.columnCount < 2) requests.push({ appendDimension: { sheetId: settings.sheetId, dimension: 'COLUMNS', length: 2 - tab.gridProperties.columnCount } })
      // A full A:B range clears obsolete rows in the same atomic request as the write.
      // stringValue keeps category names literal, including names beginning with '='.
      requests.push({ updateCells: {
        range: { sheetId: settings.sheetId, startRowIndex: 0, startColumnIndex: 0, endColumnIndex: 2 },
        rows: values.map((row) => ({ values: row.map((value) => ({ userEnteredValue: { stringValue: value } })) })),
        fields: 'userEnteredValue',
      } })
      await client.request({ url: `${url}:batchUpdate`, method: 'POST', data: { requests }, timeout: 30000 })
      const result = { categoryCount: categories.length, syncedAt: new Date().toISOString() }
      Object.assign(syncStatus, { lastSuccess: result.syncedAt, categoryCount: result.categoryCount, lastError: undefined })
      return result
    } catch (error) {
      // Do not expose Google request objects, which can contain credentials.
      syncStatus.lastError = error instanceof Error ? error.message : 'Category sync failed.'
      throw new Error(syncStatus.lastError)
    }
  })
}
