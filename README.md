# HubSpot category claims

Run on Node.js 20 or newer. Copy `.env.example` to `.env`, configure `HUBSPOT_API_KEY`, run `npm install`, then `npm run build` and `npm start`.

## Category sheet admin

1. Enable the Google Sheets API in a Google Cloud project and create a service account. Store its JSON key outside this repository and set `GOOGLE_APPLICATION_CREDENTIALS` to its absolute path. Google Cloud deployments can also use an attached service account with Application Default Credentials.
2. Share your destination spreadsheet with that service account's email as an **Editor**.
3. Set a strong `ADMIN_PASSWORD` and a separate random `CRON_SECRET` in the server environment. `ADMIN_USERNAME` defaults to `admin`. Use HTTPS in production.
4. Open `/admin`, sign in using the browser's authentication prompt, and save the spreadsheet URL or ID and destination tab's numeric `gid` (from its URL). Use a dedicated tab; sync owns all of columns **A:B**.
5. Click **Sync now** to verify access. Output is `Category | Status`, with `Claimed` or `Unclaimed` for each distinct nonempty category found on HubSpot companies, sorted alphabetically. A category is claimed if any company has `faces_category_claimed` or `is_faces_category_owner` set. This rule also applies to availability on the claim form.

Settings survive restarts in `data/category-sync.json`. Set `CATEGORY_SYNC_SETTINGS_FILE` to a path on persistent storage when deploying. Run one application instance for this file-backed configuration; overlap protection is in-process. The admin status shows sync results since the last server startup.

## Every 15 minutes

Configure an external scheduler to make this request every 15 minutes:

```http
POST https://YOUR_DOMAIN/cron/categories
Authorization: Bearer YOUR_CRON_SECRET
```

Linux crontab example (replace the domain and secret):

```cron
*/15 * * * * curl --fail --silent --show-error --max-time 840 -X POST -H "Authorization: Bearer YOUR_CRON_SECRET" https://YOUR_DOMAIN/cron/categories
```

Keep the cron configuration private. On Windows, use Task Scheduler or a hosted scheduler with the same interval and HTTP request. Saving admin settings does not install a scheduler.

Successful calls return JSON containing `categoryCount` and `syncedAt`; failures return non-2xx responses. Schedule monitoring/retries in the cron service. Each run fetches fresh HubSpot data, replaces A:B, and removes obsolete entries. Columns C onward and cell formatting are preserved. Category names are written as literal text. A failed HubSpot read does not change the spreadsheet.

The HubSpot company search API has a 10,000-result limit; an account exceeding that matching-company limit needs a different retrieval strategy before using this sync.

Google references: [Application Default Credentials](https://cloud.google.com/docs/authentication/application-default-credentials), [Sheets updateCells](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/request#UpdateCellsRequest).

## Checks

Run `npm test` to compile and run mocked integration tests. Tests do not contact HubSpot or Google or modify a real spreadsheet.
