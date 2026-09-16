import 'dotenv/config'
import express, { Request, Response } from 'express'
import { adminRouter } from './admin'
import {
  CategoryOption,
  claimCompany,
  getAvailableCategoryOptions,
  getCompanyById,
  getCompanyFacesCategory,
  getCompanyName,
  resolveSubmittedCompanyId,
  sendFormSubmissionWebhook,
} from './hubspot'

const CUSTOM_CATEGORY_VALUE = '__custom__'
const THANK_YOU_MESSAGE =
  'A member of our team will be in touch soon to explain the next steps and answer any questions you may have.'

const port = Number(process.env.PORT ?? 3000)

type PageState = {
  companyId?: string
  companyName?: string
  customFacesCategory?: string
  facesCategory?: string
  message?: string
  readonlyCompanyName?: boolean
  thankYou?: boolean
  useCustomCategory?: boolean
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function getStringParam(value: unknown): string {
  if (Array.isArray(value)) {
    return String(value[0] ?? '').trim()
  }

  return String(value ?? '').trim()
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
  const hubspotFacesCategory = getCompanyFacesCategory(company)

  return {
    ...state,
    companyName: getCompanyName(company),
    facesCategory: facesCategoryParam || hubspotFacesCategory,
    readonlyCompanyName: true,
  }
}

function renderPage(options: CategoryOption[], state: PageState = {}): string {
  const selectedCategory = state.useCustomCategory ? CUSTOM_CATEGORY_VALUE : state.facesCategory
  const optionHtml = options
    .map(
      (option) => {
        const selected = option.category === selectedCategory ? ' selected' : ''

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
  const customCategorySelected = selectedCategory === CUSTOM_CATEGORY_VALUE
  const customCategoryHidden = customCategorySelected ? '' : ' hidden'
  const customCategoryRequired = customCategorySelected ? 'required' : ''
  const customCategoryOptionSelected = customCategorySelected ? ' selected' : ''
  const mainHtml = state.thankYou
    ? `<h1>Thank You</h1>
    <p class="status">${escapeHtml(THANK_YOU_MESSAGE)}</p>`
    : `<h1>Claim Your Category</h1>
    ${statusHtml}
    <form action="/claim" method="post">
      ${hiddenCompanyId}
      ${companyNameField}
      <label for="facesCategory">Faces category</label>
      <select id="facesCategory" name="facesCategory" required>
        <option value="">Select a category</option>
        ${optionHtml}
        <option value="${CUSTOM_CATEGORY_VALUE}"${customCategoryOptionSelected}>I don't see my category</option>
      </select>
      <div id="customCategoryField"${customCategoryHidden}>
        <label for="customFacesCategory">Category name</label>
        <input
          id="customFacesCategory"
          name="customFacesCategory"
          type="text"
          value="${escapeHtml(state.customFacesCategory ?? '')}"
          ${customCategoryRequired}
        >
      </div>
      <button type="submit">Claim category</button>
    </form>`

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

    [hidden] {
      display: none;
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
    ${mainHtml}
  </main>
  <script>
    const facesCategory = document.getElementById('facesCategory')
    const customCategoryField = document.getElementById('customCategoryField')
    const customFacesCategory = document.getElementById('customFacesCategory')

    function syncCustomCategoryField() {
      if (!facesCategory || !customCategoryField || !customFacesCategory) {
        return
      }

      const isCustomCategory = facesCategory.value === '${CUSTOM_CATEGORY_VALUE}'

      customCategoryField.hidden = !isCustomCategory
      customFacesCategory.required = isCustomCategory
    }

    facesCategory?.addEventListener('change', syncCustomCategoryField)
    syncCustomCategoryField()
  </script>
</body>
</html>`
}

const app = express()

app.use(express.urlencoded({ extended: false }))
app.use(adminRouter)

app.get('/', async (request: Request, response: Response) => {
  try {
    const state = await buildPageStateFromQuery(request)

    response.send(renderPage(await getAvailableCategoryOptions(), state))
  } catch (error) {
    console.error(error)
    //response.status(500).send(renderPage([], { message: 'Unable to load HubSpot company details.' }))
  }
})

app.post('/claim', async (request: Request, response: Response) => {
  const companyId = String(request.body.companyId ?? '').trim()
  const companyName = String(request.body.companyName ?? '').trim()
  const selectedFacesCategory = String(request.body.facesCategory ?? '').trim()
  const customFacesCategory = String(request.body.customFacesCategory ?? '').trim()
  const useCustomCategory = selectedFacesCategory === CUSTOM_CATEGORY_VALUE
  const facesCategory = useCustomCategory ? customFacesCategory : selectedFacesCategory
  const state: PageState = {
    companyId,
    companyName,
    customFacesCategory,
    facesCategory: selectedFacesCategory,
    useCustomCategory,
  }

  if (!facesCategory) {
    const message = useCustomCategory ? 'Enter a category name.' : 'Select a faces category.'

    response
      .status(400)
      .send(renderPage(await getAvailableCategoryOptions(), { ...state, message }))
    return
  }

  try {
    const submittedCompanyId = await resolveSubmittedCompanyId(companyId, companyName, facesCategory, !useCustomCategory)
    await claimCompany(submittedCompanyId, facesCategory, !useCustomCategory)
    await sendFormSubmissionWebhook({
      companyId: submittedCompanyId,
      companyName,
      customFacesCategory,
      facesCategory,
      selectedFacesCategory,
    })

    response.send(renderPage([], { thankYou: true }))
  } catch (error) {
    console.error(error)
    const message = error instanceof Error ? error.message : 'Unable to claim that category.'

    response.status(500).send(renderPage(await getAvailableCategoryOptions(), { ...state, message }))
  }
})

app.listen(port, () => {
  console.log(`HubSpot category claim form running at http://localhost:${port}`)
})
