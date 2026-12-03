import { describe, expect, it } from 'vitest'
import type { Estimate } from '../src/api.js'
import { ICON_URL, SERVER_NAME, SERVER_VERSION, WEBSITE_URL, withAddress } from '../src/server.js'
import registry from '../server.json'
import pkg from '../package.json'
import { callTool, fakeFetch, payload, rpc, toolText } from './helpers.js'

const solasta = { slug: 'solasta', displayName: 'Solasta Lighting', websiteUrl: 'https://mysolasta.com', phone: '801-555-2368' }

const dealers = (url: URL) => {
  if (url.pathname !== '/api/public/dealers') return undefined
  const zip = url.searchParams.get('zip')
  return zip?.startsWith('84')
    ? payload({ postalCode: zip, covered: true, dealers: [solasta] })
    : payload({ postalCode: zip, covered: false, dealers: [] })
}

const estimate: Estimate = {
  estimateId: 'MAPE:1:abc', source: 'Kml', feet: 180, uncertainty: 0.1, lowFeet: 162, highFeet: 198,
  productSku: 'P001', productName: 'Permanent rail', variantName: 'Black', promotion: null, taxRate: 0.0725,
  lowTotal: 4150, highTotal: 5100, monthlyFrom: { termMonths: 60, apr: 0.0799, amount: 84, label: 'Enhancify 60' },
  validUntil: '2026-12-21T00:00:00Z', warnings: [], disclaimer: 'This is an estimate, not a quote.',
}

const estimates = (url: URL) => url.pathname === '/api/public/solasta/estimates' ? payload(estimate) : undefined

describe('MCP endpoint', () => {
  it('lists the tools', async () => {
    const result = await rpc('tools/list', {}, fakeFetch().fetch)
    const names = result.tools.map((t: { name: string }) => t.name).sort()
    expect(names).toEqual(['check_kml', 'estimate_from_address', 'estimate_from_kml', 'find_dealer', 'get_dealer_info',
      'kml_instructions', 'list_products', 'request_quote'].concat(['drawing_upload_link', 'estimate_from_drawing', 'get_estimate']).sort())
  })

  it('takes no dealer argument on a dealer endpoint', async () => {
    const result = await rpc('tools/list', {}, fakeFetch().fetch, 'solasta')
    const estimateTool = result.tools.find((t: { name: string }) => t.name === 'estimate_from_kml')
    expect(Object.keys(estimateTool.inputSchema.properties)).not.toContain('dealer')
  })

  it('finds the dealer for a ZIP', async () => {
    const f = fakeFetch(dealers)
    const text = toolText(await callTool('find_dealer', { postalCode: '84043' }, f.fetch))
    expect(text).toContain('Solasta Lighting (dealer: "solasta")')
    expect(f.calls.find(c => c.url.pathname === '/api/public/dealers')).toBeDefined()
  })

  it('says when no dealer serves a ZIP', async () => {
    const text = toolText(await callTool('find_dealer', { postalCode: '10001' }, fakeFetch(dealers).fetch))
    expect(text).toContain('No Solasta dealer serves ZIP 10001 yet')
  })

  it('sends the KML estimate to the dealer for the ZIP and shows the range', async () => {
    const f = fakeFetch(dealers, estimates)
    const kml = '<kml>' + 'x'.repeat(100) + '</kml>'
    const result = await callTool('estimate_from_kml', { kml, postalCode: '84043', city: 'Lehi', state: 'ut' }, f.fetch)
    const text = toolText(result)
    expect(result.isError).toBeFalsy()
    expect(text).toContain('Estimated price: $4,150 to $5,100')
    expect(text).toContain('in Black')
    expect(text).toContain('Financing from about $84/month')
    expect(text).not.toContain('quote with this estimate attached')
    const sent = f.calls.find(c => c.url.pathname === '/api/public/solasta/estimates')!
    expect(sent.body).toMatchObject({ source: 'Kml', kml, postalCode: '84043', state: 'UT' })
  })

  it('shows the quote form link with the estimate attached', async () => {
    const quoteUrl = 'https://mysolasta.com/quote?estimate=MAPE%3A1%3Aabc'
    const f = fakeFetch(dealers, (url: URL) => url.pathname === '/api/public/solasta/estimates' ? payload({ ...estimate, quoteUrl }) : undefined)
    const result = await callTool('estimate_from_kml', { kml: '<kml>' + 'x'.repeat(100) + '</kml>', postalCode: '84043' }, f.fetch)
    expect(toolText(result)).toContain(`a quote with this estimate attached, open: ${quoteUrl}&zip=84043`)
  })

  it('adds the address to the quote form link so the form opens filled in', async () => {
    const quoteUrl = 'https://mysolasta.com/quote?estimate=MAPE%3A1%3Aabc'
    const f = fakeFetch(dealers, (url: URL) => url.pathname === '/api/public/solasta/estimates' ? payload({ ...estimate, quoteUrl }) : undefined)
    const result = await callTool('estimate_from_kml', { kml: '<kml>' + 'x'.repeat(100) + '</kml>', postalCode: '84043', city: 'Lehi', state: 'ut', street: '123 Main St' }, f.fetch)
    const link = new URL(toolText(result).match(/open: (\S+)/)![1]!)
    expect(Object.fromEntries(link.searchParams)).toEqual({ estimate: 'MAPE:1:abc', street: '123 Main St', city: 'Lehi', state: 'UT', zip: '84043' })
  })

  it('leaves out the link when the dealer has no quote form', () => {
    expect(withAddress(null, { street: '1 A St' })).toBeNull()
    expect(withAddress(undefined, {})).toBeUndefined()
  })

  it('passes on the API\'s validation message', async () => {
    const refuse = (url: URL) => url.pathname === '/api/public/solasta/estimates'
      ? Response.json({ payload: null, message: 'Validation failed', validationErrors: { productSku: ['No public rail P999.'] } }, { status: 400 })
      : undefined
    const result = await callTool('estimate_from_kml', { kml: 'k'.repeat(60), postalCode: '84043', productSku: 'P999' }, fakeFetch(dealers, refuse).fetch)
    expect(result.isError).toBe(true)
    expect(toolText(result)).toBe('No public rail P999.')
  })

  it('refuses a fake email before calling the API', async () => {
    const f = fakeFetch(dealers)
    const result = await callTool('request_quote', {
      firstName: 'Jane', lastName: 'Doe', email: 'test@example.com', address1: '123 Main St', city: 'Lehi', state: 'UT', postalCode: '84043',
    }, f.fetch)
    expect(result.isError).toBe(true)
    expect(f.calls.some(c => c.url.pathname.includes('quote-requests'))).toBe(false)
  })

  it('sends a quote request with the SMS consent wording', async () => {
    const quotes = (url: URL) => url.pathname === '/api/public/solasta/quote-requests'
      ? payload({ reference: 'L-1042', isNewLead: true, measurementAttached: false, message: 'Thanks, Jane! Solasta Lighting will contact you within one business day.' })
      : undefined
    const f = fakeFetch(dealers, quotes)
    const result = await callTool('request_quote', {
      firstName: 'Jane', lastName: 'Doe', email: 'jane.doe@gmail.com', phone: '(801) 762-9988', address1: '123 Main St',
      city: 'Lehi', state: 'UT', postalCode: '84043', smsConsent: true, estimateId: 'MAPE:1:abc',
    }, f.fetch)
    expect(toolText(result)).toContain('Reference: L-1042')
    const sent = f.calls.find(c => c.url.pathname === '/api/public/solasta/quote-requests')!
    expect(sent.body).toMatchObject({ smsConsent: true, outOfArea: false, estimateId: 'MAPE:1:abc' })
    expect((sent.body as { smsConsentText: string }).smsConsentText).toContain('Reply STOP')
  })

  it('keeps an out-of-area request for the default dealer, marked out of area', async () => {
    const quotes = (url: URL) => url.pathname === '/api/public/solasta/quote-requests'
      ? payload({ reference: 'L-1043', isNewLead: true, measurementAttached: false, message: 'Thanks!' })
      : undefined
    const f = fakeFetch(dealers, quotes)
    const result = await callTool('request_quote', {
      firstName: 'Sam', lastName: 'Lee', email: 'sam.lee@outlook.com', address1: '1 Broadway', city: 'New York', state: 'NY', postalCode: '10001',
    }, f.fetch)
    expect(toolText(result)).toContain('outside the areas our dealers list')
    expect(f.calls.find(c => c.url.pathname === '/api/public/solasta/quote-requests')!.body).toMatchObject({ outOfArea: true })
  })

  it('asks for a phone number when the person wants texts', async () => {
    const result = await callTool('request_quote', {
      firstName: 'Jane', lastName: 'Doe', email: 'jane.doe@gmail.com', address1: '123 Main St', city: 'Lehi', state: 'UT',
      postalCode: '84043', smsConsent: true,
    }, fakeFetch(dealers).fetch)
    expect(toolText(result)).toContain('phone number is needed')
  })

  it('serves the KML guide as a tool and a resource', async () => {
    expect(toolText(await callTool('kml_instructions', { device: 'phone' }, fakeFetch().fetch))).toContain('Google Earth app')
    const resource = await rpc('resources/read', { uri: 'solasta://guides/roofline-kml' }, fakeFetch().fetch)
    expect(resource.contents[0].text).toContain('Front 005 + Right 001')
  })

  it('reports an unconfigured API without crashing', async () => {
    const { handleMcp } = await import('../src/index.js')
    const request = new Request('https://mcp.mysolasta.com/mcp', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'find_dealer', arguments: { postalCode: '84043' } } }),
    })
    const response = await handleMcp(request, {}, undefined, 'x', fakeFetch().fetch)
    const data = (await response.json()) as { result: { isError: boolean; content: { text: string }[] } }
    expect(data.result.isError).toBe(true)
    expect(data.result.content[0]!.text).toContain('not configured')
  })

  it('says the service is down when the Identity Server cannot be reached', async () => {
    const fake = fakeFetch(dealers)
    const down = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(input.toString()).pathname === '/connect/token') throw new TypeError('fetch failed')
      return fake.fetch(input, init)
    }) as typeof fetch
    const text = toolText(await callTool('find_dealer', { postalCode: '84097' }, down))
    expect(text).toContain('estimate service is not available')
  })

  it('says the service is down when the Identity Server answers without a token', async () => {
    const fake = fakeFetch(dealers)
    const odd = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(input.toString()).pathname === '/connect/token') return new Response('<html>maintenance</html>', { status: 200 })
      return fake.fetch(input, init)
    }) as typeof fetch
    const text = toolText(await callTool('find_dealer', { postalCode: '84097' }, odd))
    expect(text).toContain('estimate service is not available')
  })

  it('says the service is down when the API cannot be reached', async () => {
    const fake = fakeFetch()
    const down = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(input.toString()).pathname.startsWith('/api/')) throw new TypeError('fetch failed')
      return fake.fetch(input, init)
    }) as typeof fetch
    const text = toolText(await callTool('find_dealer', { postalCode: '84097' }, down))
    expect(text).toContain('estimate service is not available')
  })

  it('calls fetch as a plain function, as the Workers runtime requires', async () => {
    const fake = fakeFetch(dealers)
    const strict = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation')
      return fake.fetch(input, init)
    } as typeof fetch
    const text = toolText(await callTool('find_dealer', { postalCode: '84097' }, strict))
    expect(text).toContain('Solasta Lighting')
  })
})

describe('directory metadata', () => {
  it('sets readOnlyHint, destructiveHint and openWorldHint on every tool', async () => {
    const result = await rpc('tools/list', {}, fakeFetch().fetch)
    expect(result.tools.length).toBeGreaterThan(0)
    for (const tool of result.tools) {
      for (const hint of ['readOnlyHint', 'destructiveHint', 'openWorldHint']) {
        expect(typeof tool.annotations?.[hint], `${tool.name}.${hint}`).toBe('boolean')
      }
      if (tool.annotations.readOnlyHint) expect(tool.annotations.destructiveHint, tool.name).toBe(false)
    }
  })

  it('repeats each tool title in annotations.title for the Claude directory', async () => {
    const result = await rpc('tools/list', {}, fakeFetch().fetch)
    for (const tool of result.tools) {
      expect(tool.title, tool.name).toBeTruthy()
      expect(tool.annotations?.title, tool.name).toBe(tool.title)
    }
  })

  it('returns the icon and website on initialize', async () => {
    const result = await rpc('initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' },
    }, fakeFetch().fetch)
    expect(result.serverInfo).toMatchObject({ name: SERVER_NAME, version: SERVER_VERSION, websiteUrl: WEBSITE_URL })
    expect(result.serverInfo.icons).toEqual([{ src: ICON_URL, mimeType: 'image/svg+xml', sizes: ['any'] }])
  })

  it('keeps server.json in step with the server', () => {
    expect(registry.version).toBe(SERVER_VERSION)
    expect(pkg.version).toBe(SERVER_VERSION)
    expect(registry.websiteUrl).toBe(WEBSITE_URL)
    expect(registry.icons[0]?.src).toBe(ICON_URL)
    expect(registry.description.length).toBeLessThanOrEqual(100)
    expect(registry.remotes).toEqual([{ type: 'streamable-http', url: 'https://mcp.mysolasta.com/mcp' }])
  })
})

describe('OpenAI domain verification', () => {
  const challenge = async (env: Record<string, unknown>) => {
    const { default: worker } = await import('../src/index.js')
    return worker.fetch(new Request('https://mcp.mysolasta.com/.well-known/openai-apps-challenge'), env as never)
  }

  it('serves only the token as plain text', async () => {
    const response = await challenge({ OPENAI_APPS_CHALLENGE: ' tok_123 \n' })
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toContain('text/plain')
    expect(await response.text()).toBe('tok_123')
  })

  it('is 404 until the token is set', async () => {
    expect((await challenge({})).status).toBe(404)
  })
})
