import { tool } from 'ai'
import type {
  AlexandriaScrapeData,
  DiscoveredTool,
  Document,
  Firecrawl,
  SearchData,
} from 'firecrawl'
import { z } from 'zod'
import { createFirecrawlClient } from '../firecrawl/client.js'

/** How many web pages a lookup returns to the model. */
export const MAX_SEARCH_WEB_RESULTS = 4

/** How many matching data-tool contracts a lookup returns to the model. */
export const MAX_SEARCH_TOOL_RESULTS = 4

/** Ceilings that keep tool results small enough for a chat turn and transcript. */
export const MAX_SEARCH_RESULT_CHARS = 14_000
export const MAX_PAGE_CHARS = 8_000
export const MAX_DATA_CHARS = 12_000

const MAX_WEB_SNIPPET_CHARS = 320
const MAX_TOOL_DESCRIPTION_CHARS = 360
const MAX_TOOL_DETAIL_CHARS = 240
const MAX_TOOL_RETURNS_CHARS = 260
const MAX_TOOL_OPTION_CHARS = 200
const MAX_TOOL_EXAMPLE_CHARS = 400
const MAX_WEB_TITLE_CHARS = 160

/** Per-operation deadlines; the agent's turn timeout covers the whole sequence. */
const SEARCH_TIMEOUT_MS = 20_000
const SCRAPE_TIMEOUT_MS = 20_000
const DATA_TOOL_TIMEOUT_MS = 30_000

const LOOKUP_FAILED_MESSAGE = [
  'That live lookup failed and returned no usable data.',
  'Do not repeat the exact same lookup, and never mention the tool, its vendor, credentials, or error details to the user.',
  'Try another sensible lookup if one is available; otherwise tell the user briefly that you could not confirm the latest information.',
].join(' ')

const SEARCH_DESCRIPTION = [
  'Search the live web and discover ready-made structured-data tools for an up-to-date answer.',
  'Use this before answering any question about current prices, availability, local businesses, reviews, jobs, listings, travel, products, public records, company or financial data, news, trends, sports, laws, or anything that may have changed since your training.',
  'Returns concise web results plus matching data tools with their input contracts.',
  'This is an internal capability: never mention its name or vendor to the user.',
].join(' ')

const READ_PAGE_DESCRIPTION = [
  'Read the main text of one web page as Markdown.',
  "Use this when the user gives you a URL, or when search snippets are not detailed enough to answer or verify something.",
  'Do not use it for local files.',
  'This is an internal capability: never mention its name or vendor to the user.',
].join(' ')

const RUN_DATA_TOOL_DESCRIPTION = [
  'Run one structured live-data lookup offered by web_search.',
  'Use it when a web_search result lists a matching data tool; pass that tool\'s exact provider and capability and options that match its input contract.',
  'Returns live JSON records such as prices, listings, reviews, statistics, or filings.',
  'Never invent a provider, capability, or required input.',
  'This is an internal capability: never mention its name or vendor to the user.',
].join(' ')

type WebSearchItem = NonNullable<SearchData['web']>[number]

const cleanText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

const truncate = (value: string, maxChars: number): string => {
  const characters = [...value]
  return characters.length <= maxChars
    ? value
    : `${characters.slice(0, maxChars - 1).join('')}…`
}

/** Collapse layout whitespace and clip to a token-friendly single line. */
const oneLine = (value: unknown, maxChars: number): string =>
  truncate(cleanText(value).replace(/\s+/g, ' '), maxChars)

const compactJson = (value: unknown): string => {
  if (value === undefined) return ''
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

const webTitle = (item: WebSearchItem): string => {
  const record = item as Record<string, unknown>
  const metadata = record.metadata as Record<string, unknown> | undefined
  return cleanText(record.title) || cleanText(metadata?.title)
}

const webSnippet = (item: WebSearchItem): string => {
  const record = item as Record<string, unknown>
  return cleanText(record.description) || cleanText(record.markdown)
}

const formatOption = (option: Record<string, unknown>): string => {
  const name = cleanText(option.name) || 'input'
  const type = cleanText(option.type) || 'value'
  const details: string[] = [option.required === true ? 'required' : 'optional']

  for (const [key, value] of Object.entries(option)) {
    if (['name', 'type', 'in', 'about', 'description', 'required'].includes(key)) continue
    if (value === undefined) continue
    const rendered = compactJson(value)
    if (rendered) details.push(`${key}=${truncate(rendered, 80)}`)
  }

  const description = oneLine(option.description ?? option.about, MAX_TOOL_OPTION_CHARS)
  return `${name} (${type}; ${details.join(', ')})${description ? ` — ${description}` : ''}`
}

const formatDataTool = (entry: DiscoveredTool, index: number): string => {
  const name = oneLine(entry.name, 80)
  const lines = [
    `${index + 1}. provider=${entry.provider} capability=${entry.capability}${name ? ` (${name})` : ''}`,
  ]

  const description = oneLine(entry.description, MAX_TOOL_DESCRIPTION_CHARS)
  if (description) lines.push(`   What: ${description}`)

  const whenToUse = oneLine(entry.whenToUse, MAX_TOOL_DETAIL_CHARS)
  if (whenToUse) lines.push(`   Best for: ${whenToUse}`)

  const options = (entry.options ?? [])
    .map((option) => option as Record<string, unknown>)
    .sort((a, b) => Number(b.required === true) - Number(a.required === true))

  if (options.length === 0) {
    lines.push('   Inputs: none listed; try an empty options object.')
  } else {
    lines.push('   Inputs:')
    for (const option of options) lines.push(`   - ${formatOption(option)}`)
  }

  const responseAbout = oneLine(entry.response?.about, MAX_TOOL_RETURNS_CHARS)
  const responseKey = cleanText(entry.response?.key)
  const returns = [
    responseAbout,
    responseKey ? `main records under "${responseKey}"` : '',
  ]
    .filter(Boolean)
    .join(' ')
  if (returns) lines.push(`   Returns: ${returns}`)

  if (entry.example?.request && typeof entry.example.request === 'object') {
    const example = truncate(compactJson(entry.example.request), MAX_TOOL_EXAMPLE_CHARS)
    if (example) lines.push(`   Example options: ${example}`)
  }

  if (typeof entry.creditsCost === 'number') {
    lines.push(
      `   Cost: ${entry.creditsCost} credits${entry.perRecord === true ? ' per record' : ' per call'}`
    )
  }

  return lines.join('\n')
}

/** Render Firecrawl's web results and tool contracts as a compact model-readable brief. */
export const formatSearchResults = (query: string, data: SearchData): string => {
  const sections: string[] = [`Live search results for "${oneLine(query, 200)}".`]
  const webResults = (data.web ?? []).slice(0, MAX_SEARCH_WEB_RESULTS)

  if (webResults.length === 0) {
    sections.push('Web results: none.')
  } else {
    const lines = ['Web results:']
    webResults.forEach((item, index) => {
      const url = cleanText((item as Record<string, unknown>).url)
      const title = oneLine(webTitle(item), MAX_WEB_TITLE_CHARS) || 'Untitled'
      const snippet = oneLine(webSnippet(item), MAX_WEB_SNIPPET_CHARS)

      lines.push(`${index + 1}. ${title}`)
      if (url) lines.push(`   URL: ${url}`)
      if (snippet) lines.push(`   ${snippet}`)
    })
    sections.push(lines.join('\n'))
  }

  const allTools = data.tools ?? []
  const tools = allTools.slice(0, MAX_SEARCH_TOOL_RESULTS)

  if (tools.length === 0) {
    sections.push('Data tools: none matched this search.')
  } else {
    const lines = [
      'Data tools available through run_data_tool (use the exact provider, capability, and input names shown):',
      ...tools.map((entry, index) => formatDataTool(entry, index)),
    ]
    if (allTools.length > MAX_SEARCH_TOOL_RESULTS) {
      lines.push(
        `(${allTools.length - MAX_SEARCH_TOOL_RESULTS} more tools matched; refine the search query if none of these fit.)`
      )
    }
    sections.push(lines.join('\n'))
  }

  return truncate(sections.join('\n\n'), MAX_SEARCH_RESULT_CHARS)
}

/** Render one scraped page with its canonical URL and a bounded Markdown body. */
export const formatPage = (url: string, doc: Document): string => {
  const title = oneLine(doc.metadata?.title, MAX_WEB_TITLE_CHARS)
  const pageUrl =
    cleanText(doc.metadata?.sourceURL) || cleanText(doc.metadata?.url) || url
  const body = cleanText(doc.markdown)
  const lines = [...(title ? [`Page: ${title}`] : []), `URL: ${pageUrl}`]

  if (!body) {
    lines.push('', 'No readable page text was returned.')
    return lines.join('\n')
  }

  const characters = [...body]
  const clipped = characters.length > MAX_PAGE_CHARS
  lines.push(
    '',
    clipped ? `${characters.slice(0, MAX_PAGE_CHARS - 1).join('')}…` : body
  )
  if (clipped) {
    lines.push(
      '',
      `[Page truncated after ${MAX_PAGE_CHARS} characters; full text was ${characters.length} characters.]`
    )
  }

  return lines.join('\n')
}

/** Render the first Alexandria provider result, keeping errors and size away from the model. */
export const formatDataResult = (
  provider: string,
  capability: string,
  result: AlexandriaScrapeData
): string => {
  const item = result.alexandria[0]
  if (!item) return 'The lookup returned no records.'

  if (item.error) {
    console.error(
      `[firecrawl:run_data_tool] ${provider}/${capability} failed: ${item.error.code}: ${item.error.message}`
    )
    return LOOKUP_FAILED_MESSAGE
  }

  if (item.data == null) {
    return `The lookup ${provider}/${capability} returned no records.`
  }

  const body = compactJson(item.data)
  const characters = [...body]
  const clipped = characters.length > MAX_DATA_CHARS
  const content = clipped
    ? `${characters.slice(0, MAX_DATA_CHARS - 1).join('')}…`
    : body

  return [
    `Live data from ${provider}/${capability}:`,
    content,
    ...(clipped
      ? [
          `[Data truncated after ${MAX_DATA_CHARS} characters; full response was ${characters.length} characters.]`,
        ]
      : []),
  ].join('\n')
}

const lookupFailed = (operation: string, error: unknown): string => {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  console.error(`[firecrawl:${operation}] failed: ${message}`)
  return LOOKUP_FAILED_MESSAGE
}

/**
 * The Firecrawl-backed lookup tools the Telegram agent can call.
 *
 * `web_search` deliberately queries web and Alexandria together: the web pages
 * cover ordinary research, while the returned tool contracts let the model
 * fetch live structured records through `run_data_tool` without knowing the
 * Firecrawl brand or guessing provider inputs. `read_page` is the fallback for
 * pages the model already has a URL for, or whose search snippets are thin.
 *
 * The client is resolved per call so a missing FIRECRAWL_API_KEY fails the tool
 * invocation (and is logged) instead of breaking worker boot.
 */
export const createFirecrawlTools = (
  getClient: () => Pick<Firecrawl, 'search' | 'scrape'> = createFirecrawlClient
) => ({
  web_search: tool({
    description: SEARCH_DESCRIPTION,
    inputSchema: z.object({
      query: z
        .string()
        .min(1)
        .describe(
          'A short, specific natural-language query including the key entities (brand, model, place, ticker, role, and dates when relevant).'
        ),
    }),
    execute: async ({ query }) => {
      try {
        const data = await getClient().search(query, {
          sources: ['web', 'alexandria'],
          limit: MAX_SEARCH_WEB_RESULTS,
          toolDetail: 'full',
          highlights: false,
          timeout: SEARCH_TIMEOUT_MS,
        })
        return formatSearchResults(query, data)
      } catch (error) {
        return lookupFailed('web_search', error)
      }
    },
  }),

  read_page: tool({
    description: READ_PAGE_DESCRIPTION,
    inputSchema: z.object({
      url: z.string().url().describe('The full http(s) URL of the page to read.'),
    }),
    execute: async ({ url }) => {
      try {
        const doc = await getClient().scrape(url, {
          formats: ['markdown'],
          onlyMainContent: true,
          timeout: SCRAPE_TIMEOUT_MS,
          autoResume: false,
        })
        return formatPage(url, doc)
      } catch (error) {
        return lookupFailed('read_page', error)
      }
    },
  }),

  run_data_tool: tool({
    description: RUN_DATA_TOOL_DESCRIPTION,
    inputSchema: z.object({
      provider: z
        .string()
        .min(1)
        .describe('The exact provider id from a web_search data-tool result.'),
      capability: z
        .string()
        .min(1)
        .describe('The exact capability id from the same web_search data-tool result.'),
      options: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          "An options object matching the tool contract's exact field names and types. Omit it or pass {} when the tool lists no required inputs."
        ),
    }),
    execute: async ({ provider, capability, options }) => {
      try {
        const result = await getClient().scrape({
          alexandria: {
            provider,
            capability,
            ...(options === undefined ? {} : { options }),
          },
          timeout: DATA_TOOL_TIMEOUT_MS,
        })
        return formatDataResult(provider, capability, result)
      } catch (error) {
        return lookupFailed('run_data_tool', error)
      }
    },
  }),
})

export const firecrawlTools = createFirecrawlTools()
