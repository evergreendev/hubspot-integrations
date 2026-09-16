import { Client } from '@hubspot/api-client'
import {
  FilterOperatorEnum,
  PublicObjectSearchRequest,
  SimplePublicObject,
} from '@hubspot/api-client/lib/codegen/crm/companies'

const FACES_CATEGORY_PROPERTY = 'faces_category'
const FACES_CATEGORY_CLAIMED_PROPERTY = 'faces_category_claimed'
const IS_FACES_CATEGORY_OWNER_PROPERTY = 'is_faces_category_owner'
const COMPANY_NAME_PROPERTY = 'name'
const FORM_SUBMISSION_WEBHOOK_URL = 'https://api.hubapi.com/automation/v4/webhook-triggers/19653465/gyv3L3i'

function requiredEnv(name: string): string {
  const value = process.env[name]

  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`)
  }

  return value
}

export const hubspotClient = new Client({
  accessToken: requiredEnv('HUBSPOT_API_KEY'),
})

export type CategoryOption = {
  category: string
  companyCount: number
}

export type HubspotCompany = SimplePublicObject

export type FormSubmissionWebhookPayload = {
  companyId: string
  companyName: string
  customFacesCategory: string
  facesCategory: string
  selectedFacesCategory: string
}

function isTruthyHubspotValue(value: string | null | undefined): boolean {
  return value === 'true' || value === 'True' || value === 'TRUE' || value === '1'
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
    properties: [FACES_CATEGORY_PROPERTY, FACES_CATEGORY_CLAIMED_PROPERTY, IS_FACES_CATEGORY_OWNER_PROPERTY],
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

export async function getCompanyById(companyId: string): Promise<HubspotCompany> {
  return hubspotClient.crm.companies.basicApi.getById(companyId, [
    COMPANY_NAME_PROPERTY,
    FACES_CATEGORY_PROPERTY,
    FACES_CATEGORY_CLAIMED_PROPERTY,
  ])
}

export function getCompanyName(company: HubspotCompany): string {
  return company.properties[COMPANY_NAME_PROPERTY]?.trim() ?? ''
}

export function getCompanyFacesCategory(company: HubspotCompany): string | undefined {
  return company.properties[FACES_CATEGORY_PROPERTY]?.trim()
}

export async function getAvailableCategoryOptions(): Promise<CategoryOption[]> {
  return (await getCategoryStatuses()).filter((option) => !option.claimed)
}

export async function getCategoryStatuses(): Promise<(CategoryOption & { claimed: boolean })[]> {
  const companies = await getCompaniesWithFacesCategory()
  const claimedCategories = new Set<string>()
  const countsByCategory = new Map<string, number>()

  for (const company of companies) {
    const category = getCompanyFacesCategory(company)

    if (!category) {
      continue
    }

    countsByCategory.set(category, (countsByCategory.get(category) ?? 0) + 1)

    if (isTruthyHubspotValue(company.properties[FACES_CATEGORY_CLAIMED_PROPERTY]) ||
        isTruthyHubspotValue(company.properties[IS_FACES_CATEGORY_OWNER_PROPERTY])) {
      claimedCategories.add(category)
    }
  }

  return [...countsByCategory.entries()]
    .map(([category, companyCount]) => ({ category, companyCount, claimed: claimedCategories.has(category) }))
    .sort((left, right) => left.category.localeCompare(right.category))
}

async function findCompaniesByName(companyName: string, facesCategory?: string): Promise<SimplePublicObject[]> {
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
          ...(facesCategory
            ? [
                {
                  propertyName: FACES_CATEGORY_PROPERTY,
                  operator: FilterOperatorEnum.Eq,
                  value: facesCategory,
                },
              ]
            : []),
        ],
      },
    ],
  })
}

export async function resolveSubmittedCompanyId(
  companyId: string,
  companyName: string,
  facesCategory: string,
  matchCategory = true,
): Promise<string> {
  if (companyId) {
    return companyId
  }

  if (!companyName) {
    throw new Error('Enter a company name.')
  }

  const matchingCompanies = await findCompaniesByName(companyName, matchCategory ? facesCategory : undefined)

  if (matchingCompanies.length === 0) {
    throw new Error(`No company named "${companyName}" was found.`)
  }

  if (matchingCompanies.length > 1) {
    throw new Error(`Multiple companies named "${companyName}" were found. Open the form with a companyId URL parameter.`)
  }

  return matchingCompanies[0].id
}

export async function claimCompany(
  companyId: string,
  facesCategory: string,
  validateCategory = true,
): Promise<void> {
  const companiesInCategory = await searchCompanies({
    properties: [FACES_CATEGORY_PROPERTY, FACES_CATEGORY_CLAIMED_PROPERTY, IS_FACES_CATEGORY_OWNER_PROPERTY],
    filterGroups: [
      {
        filters: [
          {
            propertyName: FACES_CATEGORY_PROPERTY,
            operator: FilterOperatorEnum.Eq,
            value: facesCategory,
          },
        ],
      },
    ],
  })
  const categoryAvailable =
    !validateCategory ||
    (companiesInCategory.length > 0 &&
      companiesInCategory.every(
        (company) => !isTruthyHubspotValue(company.properties[FACES_CATEGORY_CLAIMED_PROPERTY]) &&
          !isTruthyHubspotValue(company.properties[IS_FACES_CATEGORY_OWNER_PROPERTY]),
      ))

  if (!categoryAvailable) {
    throw new Error(`"${facesCategory}" is no longer available to claim.`)
  }

  await Promise.all([
    hubspotClient.crm.companies.basicApi.update(companyId, {
      properties: {
        [FACES_CATEGORY_PROPERTY]: facesCategory,
        [IS_FACES_CATEGORY_OWNER_PROPERTY]: 'true',
      },
    }),
    ...companiesInCategory
      .filter((company) => company.id !== companyId)
      .map((company) =>
        hubspotClient.crm.companies.basicApi.update(company.id, {
          properties: {
            [FACES_CATEGORY_CLAIMED_PROPERTY]: 'true',
          },
        }),
      ),
  ])
}

export async function sendFormSubmissionWebhook(payload: FormSubmissionWebhookPayload): Promise<void> {
  const response = await fetch(FORM_SUBMISSION_WEBHOOK_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  })

  if (!response.ok) {
    throw new Error(`Unable to send form data to HubSpot webhook. HubSpot returned ${response.status}.`)
  }
}
