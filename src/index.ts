import 'dotenv/config'
import express, { Request, Response } from 'express'
import { Client } from '@hubspot/api-client'
import {
  FilterOperatorEnum,
  PublicObjectSearchRequest,
  SimplePublicObject,
} from '@hubspot/api-client/lib/codegen/crm/companies'

const FACES_CATEGORY_PROPERTY = 'faces_category'
const FACES_CATEGORY_CLAIMED_PROPERTY = 'faces_category_claimed'
const COMPANY_NAME_PROPERTY = 'name'

function requiredEnv(name: string): string {
  const value = process.env[name]

  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`)
  }

  return value
}

const hubspotApiKey = requiredEnv('HUBSPOT_API_KEY')
const port = Number(process.env.PORT ?? 3000)

export const hubspotClient = new Client({
  accessToken: hubspotApiKey,
})

type CategoryOption = {
  category: string
  companyCount: number
}

type PageState = {
  companyId?: string
  companyName?: string
  facesCategory?: string
  message?: string
  readonlyCompanyName?: boolean
}

function isTruthyHubspotValue(value: string | null | undefined): boolean {
  return value === 'true' || value === 'True' || value === 'TRUE' || value === '1'
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

async function searchCompanies(request: PublicObjectSearchRequest): Promise<SimplePublicObject[]> {
  const companies: SimplePublicObject[] = []
  let after: string | undefined

  do {
    const response = await hubspotClient.crm.companies.searchApi.doSearch({
      ...request,
      after,
      limit: 100,
    })

    companies.push(...response.results)
    after = response.paging?.next?.after
  } while (after)

  return companies
}

async function getCompaniesWithFacesCategory(): Promise<SimplePublicObject[]> {
  return searchCompanies({
    properties: [FACES_CATEGORY_PROPERTY, FACES_CATEGORY_CLAIMED_PROPERTY],
    filterGroups: [
      {
        filters: [
          {
            propertyName: FACES_CATEGORY_PROPERTY,
            operator: FilterOperatorEnum.HasProperty,
          },
        ],
      },
    ],
  })
}

function getStringParam(value: unknown): string {
  if (Array.isArray(value)) {
    return String(value[0] ?? '').trim()
  }

  return String(value ?? '').trim()
}

async function getCompanyById(companyId: string): Promise<SimplePublicObject> {
  return hubspotClient.crm.companies.basicApi.getById(companyId, [
    COMPANY_NAME_PROPERTY,
    FACES_CATEGORY_PROPERTY,
    FACES_CATEGORY_CLAIMED_PROPERTY,
  ])
}

async function buildPageStateFromQuery(request: Request): Promise<PageState> {
  const companyId = getStringParam(request.query.companyId)
  const facesCategoryParam = getStringParam(request.query.facesCategory)
  const state: PageState = {
    companyId,
    facesCategory: facesCategoryParam,
  }

  if (!companyId) {
    return state
  }

  const company = await getCompanyById(companyId)
  const hubspotFacesCategory = company.properties[FACES_CATEGORY_PROPERTY]?.trim()

  return {
    ...state,
    companyName: company.properties[COMPANY_NAME_PROPERTY]?.trim() ?? '',
    facesCategory: facesCategoryParam || hubspotFacesCategory,
    readonlyCompanyName: true,
  }
}

async function getAvailableCategoryOptions(): Promise<CategoryOption[]> {
  const companies = await getCompaniesWithFacesCategory()
  const claimedCategories = new Set<string>()
  const countsByCategory = new Map<string, number>()

  for (const company of companies) {
    const category = company.properties[FACES_CATEGORY_PROPERTY]?.trim()

    if (!category) {
      continue
    }

    countsByCategory.set(category, (countsByCategory.get(category) ?? 0) + 1)

    if (isTruthyHubspotValue(company.properties[FACES_CATEGORY_CLAIMED_PROPERTY])) {
      claimedCategories.add(category)
    }
  }

  return [...countsByCategory.entries()]
    .filter(([category]) => !claimedCategories.has(category))
    .map(([category, companyCount]) => ({ category, companyCount }))
    .sort((left, right) => left.category.localeCompare(right.category))
}

async function isCategoryAvailable(category: string): Promise<boolean> {
  const companies = await searchCompanies({
    properties: [FACES_CATEGORY_PROPERTY, FACES_CATEGORY_CLAIMED_PROPERTY],
    filterGroups: [
      {
        filters: [
          {
            propertyName: FACES_CATEGORY_PROPERTY,
            operator: FilterOperatorEnum.Eq,
            value: category,
          },
        ],
      },
    ],
  })

  return (
    companies.length > 0 &&
    companies.every((company) => !isTruthyHubspotValue(company.properties[FACES_CATEGORY_CLAIMED_PROPERTY]))
  )
}

async function findCompanyByName(companyName: string, facesCategory: string): Promise<SimplePublicObject[]> {
  return searchCompanies({
    properties: [COMPANY_NAME_PROPERTY, FACES_CATEGORY_PROPERTY, FACES_CATEGORY_CLAIMED_PROPERTY],
    filterGroups: [
      {
        filters: [
          {
            propertyName: COMPANY_NAME_PROPERTY,
            operator: FilterOperatorEnum.Eq,
            value: companyName,
          },
          {
            propertyName: FACES_CATEGORY_PROPERTY,
            operator: FilterOperatorEnum.Eq,
            value: facesCategory,
          },
        ],
      },
    ],
  })
}

async function resolveSubmittedCompanyId(companyId: string, companyName: string, facesCategory: string): Promise<string> {
  if (companyId) {
    return companyId
  }

  if (!companyName) {
    throw new Error('Enter a company name.')
  }

  const matchingCompanies = await findCompanyByName(companyName, facesCategory)

  if (matchingCompanies.length === 0) {
    throw new Error(`No company named "${companyName}" was found for "${facesCategory}".`)
  }

  if (matchingCompanies.length > 1) {
    throw new Error(`Multiple companies named "${companyName}" were found. Open the form with a companyId URL parameter.`)
  }

  return matchingCompanies[0].id
}

async function claimCompany(companyId: string, facesCategory: string): Promise<void> {
  const categoryAvailable = await isCategoryAvailable(facesCategory)

  if (!categoryAvailable) {
    throw new Error(`"${facesCategory}" is no longer available to claim.`)
  }

  await hubspotClient.crm.companies.basicApi.update(companyId, {
    properties: {
      [FACES_CATEGORY_CLAIMED_PROPERTY]: 'true',
    },
  })
}

function renderPage(options: CategoryOption[], state: PageState = {}): string {
  const optionHtml = options
    .map(
      (option) => {
        const selected = option.category === state.facesCategory ? ' selected' : ''

        return `<option value="${escapeHtml(option.category)}"${selected}>${escapeHtml(option.category)}</option>`
      },
    )
    .join('')

  const statusHtml = state.message ? `<p class="status">${escapeHtml(state.message)}</p>` : ''
  const hiddenCompanyId = state.companyId
    ? `<input type="hidden" name="companyId" value="${escapeHtml(state.companyId)}">`
    : ''
  const readonlyCompanyName = state.readonlyCompanyName ? 'readonly' : ''
  const companyNameField = `<label for="companyName">Company name</label>
      <input id="companyName" name="companyName" type="text" value="${escapeHtml(state.companyName ?? '')}" ${readonlyCompanyName} required>`
  const disabled = options.length === 0 ? 'disabled' : ''
  const emptyOption =
    options.length === 0
      ? '<option>No unclaimed categories available</option>'
      : '<option value="">Select a category</option>'

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Claim Faces Category</title>
  <style>
    :root {
      color-scheme: light;
      font-family: "Helvetica Neue", Arial, sans-serif;
      background: #ffffff;
      color: #273136;
      --slate: #3d4a50;
      --ink: #20282c;
      --muted: #6f7b80;
      --line: #d8dedf;
      --accent: #a88750;
    }

    * {
      box-sizing: border-box;
    }

    body {
      margin: 0;
      min-height: 100vh;
      background:
        linear-gradient(180deg, rgba(61, 74, 80, 0.05), rgba(255, 255, 255, 0) 220px),
        #ffffff;
    }

    .site-header {
      border-bottom: 1px solid var(--line);
      padding: 18px 24px 0;
      text-align: center;
    }

    .utility {
      display: flex;
      justify-content: flex-end;
      max-width: 1080px;
      margin: 0 auto 20px;
      color: var(--muted);
      font-size: 12px;
      letter-spacing: 1.6px;
      text-transform: uppercase;
    }

    .brand-logo {
      width: min(100%, 360px);
      height: auto;
      display: inline-block;
    }

    .nav {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 18px;
      margin-top: 24px;
      padding: 14px 0;
      border-top: 1px solid var(--line);
      color: var(--slate);
      font-size: 12px;
      letter-spacing: 1.5px;
      text-transform: uppercase;
    }

    main {
      width: min(100% - 32px, 620px);
      margin: 62px auto;
    }

    .year {
      margin: 0 0 8px;
      color: var(--accent);
      font-size: 13px;
      letter-spacing: 2px;
      text-align: center;
      text-transform: uppercase;
    }

    h1 {
      margin: 0 0 34px;
      color: var(--ink);
      font-family: Georgia, "Times New Roman", serif;
      font-size: clamp(36px, 8vw, 64px);
      font-weight: 400;
      line-height: 1.02;
      text-align: center;
    }

    form {
      padding: 30px 0 0;
      border-top: 1px solid var(--line);
    }

    label {
      display: block;
      margin-bottom: 10px;
      color: var(--slate);
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 1.4px;
      text-transform: uppercase;
    }

    input,
    select,
    button {
      width: 100%;
      min-height: 44px;
      border-radius: 6px;
      font: inherit;
    }

    input {
      border: 1px solid var(--line);
      padding: 0 12px;
      margin-bottom: 16px;
      color: var(--ink);
      background: #ffffff;
    }

    input[readonly] {
      background: #f7f7f5;
      color: var(--muted);
      cursor: default;
    }

    select {
      border: 1px solid var(--line);
      padding: 0 12px;
      background: #ffffff;
      color: var(--ink);
    }

    button {
      margin-top: 20px;
      border: 0;
      border-radius: 0;
      background: var(--slate);
      color: #ffffff;
      cursor: pointer;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 1.6px;
      text-transform: uppercase;
      transition:
        background 160ms ease,
        color 160ms ease;
    }

    button:hover:not(:disabled) {
      background: var(--ink);
    }

    button:disabled {
      background: #aab3b6;
      cursor: not-allowed;
    }

    .status {
      margin: 0 0 22px;
      padding: 12px;
      border-left: 3px solid var(--accent);
      background: #f7f7f5;
      color: var(--slate);
      font-size: 14px;
      line-height: 1.5;
    }

    @media (max-width: 560px) {
      .site-header {
        padding-inline: 16px;
      }

      .utility {
        justify-content: center;
      }

      .nav {
        gap: 12px;
      }

      main {
        margin: 42px auto;
      }
    }
  </style>
</head>
<body>
  <header class="site-header">
    <img
      class="brand-logo"
      src="https://facesoftheblackhills.com/wp-content/uploads/2022/09/Faces_MainLogo_Slate.png"
      alt="Faces of the Black Hills"
    >
  </header>
  <main>
    <h1>Claim Your Category</h1>
    ${statusHtml}
    <form action="/claim" method="post">
      ${hiddenCompanyId}
      ${companyNameField}
      <label for="facesCategory">Faces category</label>
      <select id="facesCategory" name="facesCategory" required ${disabled}>
        ${emptyOption}
        ${optionHtml}
      </select>
      <button type="submit" ${disabled}>Claim category</button>
    </form>
  </main>
</body>
</html>`
}

const app = express()

app.use(express.urlencoded({ extended: false }))

app.get('/', async (request: Request, response: Response) => {
  try {
    const state = await buildPageStateFromQuery(request)

    response.send(renderPage(await getAvailableCategoryOptions(), state))
  } catch (error) {
    console.error(error)
    response.status(500).send(renderPage([], { message: 'Unable to load HubSpot company details.' }))
  }
})

app.post('/claim', async (request: Request, response: Response) => {
  const companyId = String(request.body.companyId ?? '').trim()
  const companyName = String(request.body.companyName ?? '').trim()
  const facesCategory = String(request.body.facesCategory ?? '').trim()
  const state: PageState = { companyId, companyName, facesCategory }

  if (!facesCategory) {
    response
      .status(400)
      .send(renderPage(await getAvailableCategoryOptions(), { ...state, message: 'Select a faces category.' }))
    return
  }

  try {
    const submittedCompanyId = await resolveSubmittedCompanyId(companyId, companyName, facesCategory)
    await claimCompany(submittedCompanyId, facesCategory)
    const message = `Claimed "${facesCategory}" for this company.`

    response.send(renderPage(await getAvailableCategoryOptions(), { ...state, companyId: submittedCompanyId, message }))
  } catch (error) {
    console.error(error)
    const message = error instanceof Error ? error.message : 'Unable to claim that category.'

    response.status(500).send(renderPage(await getAvailableCategoryOptions(), { ...state, message }))
  }
})

app.listen(port, () => {
  console.log(`HubSpot category claim form running at http://localhost:${port}`)
})
