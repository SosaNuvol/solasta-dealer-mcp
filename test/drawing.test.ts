import { describe, expect, it } from 'vitest'
import { SolastaApi, type Estimate } from '../src/api.js'
import { checkDrawingUrl, cleanFileName, directDownloadUrl, DrawingError, fetchDrawing, MAX_DRAWING_BYTES } from '../src/drawing.js'
import { handleUploadPage } from '../src/uploadPage.js'
import { callTool, env, fakeFetch, payload, rpc, toolText } from './helpers.js'

const solasta = { slug: 'solasta', displayName: 'Solasta Lighting' }
const dealers = (url: URL) => {
  if (url.pathname !== '/api/public/dealers') return undefined
  const zip = url.searchParams.get('zip')
  return zip?.startsWith('84')
    ? payload({ postalCode: zip, covered: true, dealers: [solasta] })
    : payload({ postalCode: zip, covered: false, dealers: [] })
}

const PDF = new TextEncoder().encode('%PDF-1.7\n' + 'x'.repeat(2000))
const pdfAt = (href: string, headers: Record<string, string> = {}) => (url: URL) =>
  url.href === href ? new Response(PDF, { headers: { 'Content-Type': 'application/pdf', ...headers } }) : undefined

const drawingEstimate: Estimate = {
  estimateId: 'MAPE:7:xyz', source: 'Drawing', feet: 296.4, uncertainty: 0.1, lowFeet: 266.8, highFeet: 326,
  productSku: 'P001', productName: 'Permanent rail', promotion: null, taxRate: 0.0725,
  lowTotal: 9100, highTotal: 11150, monthlyFrom: null, validUntil: '2027-01-01T00:00:00Z',
  warnings: ['Measured from the drawing\'s roof plan: the dealer checks it against the building, since what was built can differ from the plans.'],
  disclaimer: 'This is an estimate range at retail prices, not a quote.',
  quoteUrl: 'https://mysolasta.com/quote?estimate=MAPE%3A7%3Axyz',
  drawing: {
    pageNumber: 2, scaleText: '1/4" = 1\'-0"', feetPerInch: 4, front: 'Bottom', outlineFeet: 200, raisedFeet: 96.4,
    raisedRunCount: 2, roofAreaSquareFeet: 2100,
    locations: [{ location: 'Front', feet: 80.2, roundedFeet: 80 }, { location: 'Back', feet: 76, roundedFeet: 76 }],
    levels: [{ name: 'T.O. PLATE', feet: 10, text: 'T.O. PLATE 10\' - 0"' }, { name: 'RIDGE', feet: 24.5, text: 'RIDGE 24\' - 6"' }],
  },
}
const drawingApi = (url: URL) =>
  url.pathname === '/api/public/solasta/drawing-estimates' ? payload(drawingEstimate) : undefined

describe('estimate_from_drawing', () => {
  it('downloads the PDF from the link, sends it with the form fields and shows the roof plan reading', async () => {
    const f = fakeFetch(dealers, pdfAt('https://plans.example.com/smith/house.pdf'), drawingApi)
    const result = await callTool('estimate_from_drawing', {
      drawingUrl: 'https://plans.example.com/smith/house.pdf', postalCode: '84043', city: 'Lehi', state: 'ut', street: '12 Elm St', front: 'Top',
      addOns: [{ sku: 'NC-PREWIRE', quantity: 1 }, { sku: 'CAM4K', quantity: 2 }],
    }, f.fetch)
    const text = toolText(result)

    expect(result.isError).toBeFalsy()
    expect(text).toContain('Estimated price: $9,100 to $11,150')
    expect(text).toContain('from the roof plan of the drawings, +/-10%')
    expect(text).toContain('Read from the roof plan on page 2 at 1/4" = 1\'-0": outer roof edge 200 ft, plus 96 ft of raised roof edges (2 runs).')
    expect(text).toContain('By side: Front 80 ft, Back 76 ft.')
    expect(text).toContain('Roof heights on the drawings: T.O. PLATE 10\' 0", RIDGE 24\' 6".')
    expect(text).toContain('what was built can differ from the plans')
    expect(text).toContain('pass this estimateId to request_quote')
    expect(text).toContain('street=12+Elm+St')

    const sent = f.calls.find(c => c.url.pathname === '/api/public/solasta/drawing-estimates')!
    expect(sent.method).toBe('POST')
    const form = sent.body as FormData
    expect(form).toBeInstanceOf(FormData)
    const file = form.get('file') as File
    expect(file.name).toBe('house.pdf')
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(PDF)
    expect(form.get('front')).toBe('Top')
    expect(form.get('postalCode')).toBe('84043')
    expect(form.get('state')).toBe('UT')
    expect(form.get('page')).toBeNull()
    expect(form.get('addOns')).toBe('NC-PREWIRE:1,CAM4K:2')
  })

  it('takes the file a ChatGPT user attached, which the tool asks for with openai/fileParams', async () => {
    const list = await rpc('tools/list', {}, fakeFetch().fetch)
    const tool = list.tools.find((t: { name: string }) => t.name === 'estimate_from_drawing')
    expect(tool._meta['openai/fileParams']).toEqual(['drawing'])
    // OpenAI's plugin review requires the documented file schema: download_url and file_id required.
    const drawingSchema = tool.inputSchema.properties.drawing
    expect(drawingSchema.required).toEqual(expect.arrayContaining(['download_url', 'file_id']))
    expect(drawingSchema.required).not.toContain('file_name')
    expect(drawingSchema.required).not.toContain('mime_type')
    expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: true })

    const f = fakeFetch(dealers, pdfAt('https://files.oaiusercontent.com/file-abc?sig=1'), drawingApi)
    const result = await callTool('estimate_from_drawing', {
      drawing: { download_url: 'https://files.oaiusercontent.com/file-abc?sig=1', file_id: 'file-abc', file_name: 'Smith Plans.pdf' }, postalCode: '84043',
    }, f.fetch)
    expect(result.isError).toBeFalsy()
    const form = f.calls.find(c => c.url.pathname === '/api/public/solasta/drawing-estimates')!.body as FormData
    expect((form.get('file') as File).name).toBe('Smith Plans.pdf')
  })

  it('gives the upload page when there is no drawing to pass', async () => {
    const f = fakeFetch(dealers)
    const result = await callTool('estimate_from_drawing', { postalCode: '84043' }, f.fetch)
    expect(result.isError).toBe(true)
    expect(toolText(result)).toContain('https://mcp.mysolasta.com/drawing?zip=84043')
    expect(f.calls).toHaveLength(0)
  })

  it('explains a link that opens a web page instead of the PDF', async () => {
    const f = fakeFetch(dealers, (url: URL) => url.hostname === 'plans.example.com'
      ? new Response('<html>Sign in</html>', { headers: { 'Content-Type': 'text/html' } }) : undefined)
    const result = await callTool('estimate_from_drawing', { drawingUrl: 'https://plans.example.com/view/1', postalCode: '84043' }, f.fetch)
    expect(result.isError).toBe(true)
    expect(toolText(result)).toContain('opens a web page, not the PDF itself')
    expect(f.calls.some(c => c.url.pathname.includes('drawing-estimates'))).toBe(false)
  })

  it('refuses links it should not fetch', async () => {
    for (const link of ['http://plans.example.com/a.pdf', 'https://10.0.0.5/a.pdf', 'https://localhost/a.pdf', 'https://user:pw@plans.example.com/a.pdf', 'https://intranet/a.pdf']) {
      const f = fakeFetch(dealers)
      const result = await callTool('estimate_from_drawing', { drawingUrl: link, postalCode: '84043' }, f.fetch)
      expect(result.isError, link).toBe(true)
      expect(f.calls.some(c => c.url.href.startsWith(link.slice(0, 12))), link).toBe(false)
    }
  })

  it('passes the API\'s reason when the roof plan cannot be read', async () => {
    const f = fakeFetch(dealers, pdfAt('https://plans.example.com/a.pdf'), (url: URL) =>
      url.pathname === '/api/public/solasta/drawing-estimates'
        ? Response.json({ message: 'Invalid', validationErrors: { file: ['No page titled ROOF PLAN with a scale was found.'] } }, { status: 400 })
        : undefined)
    const result = await callTool('estimate_from_drawing', { drawingUrl: 'https://plans.example.com/a.pdf', postalCode: '84043' }, f.fetch)
    expect(result.isError).toBe(true)
    expect(toolText(result)).toBe('No page titled ROOF PLAN with a scale was found.')
  })

  it('says so when no dealer serves the ZIP, without downloading anything', async () => {
    const f = fakeFetch(dealers)
    const result = await callTool('estimate_from_drawing', { drawingUrl: 'https://plans.example.com/a.pdf', postalCode: '10001' }, f.fetch)
    expect(toolText(result)).toContain('No Solasta dealer serves ZIP 10001 yet')
    expect(f.calls.some(c => c.url.hostname === 'plans.example.com')).toBe(false)
  })
})

describe('fetching a drawing', () => {
  it('turns Google Drive and Dropbox share links into downloads', () => {
    expect(directDownloadUrl(new URL('https://drive.google.com/file/d/1AbC-d_9/view?usp=sharing')).href)
      .toBe('https://drive.google.com/uc?export=download&id=1AbC-d_9')
    expect(directDownloadUrl(new URL('https://www.dropbox.com/scl/fi/abc/plans.pdf?rlkey=k&dl=0')).searchParams.get('dl')).toBe('1')
    expect(directDownloadUrl(new URL('https://plans.example.com/a.pdf')).href).toBe('https://plans.example.com/a.pdf')
  })

  it('refuses a file that says it is too large before reading it', async () => {
    const f = fakeFetch((url: URL) => url.hostname === 'plans.example.com'
      ? new Response(PDF, { headers: { 'Content-Length': String(MAX_DRAWING_BYTES + 1) } }) : undefined)
    await expect(fetchDrawing('https://plans.example.com/a.pdf', f.fetch)).rejects.toThrow(/larger than 45 MB/)
  })

  it('refuses a file that is not a PDF', async () => {
    const f = fakeFetch((url: URL) => url.hostname === 'plans.example.com' ? new Response('PK\u0003\u0004 zip') : undefined)
    await expect(fetchDrawing('https://plans.example.com/a.zip', f.fetch)).rejects.toThrow(DrawingError)
  })

  it('names the file from Content-Disposition, kept plain', async () => {
    const f = fakeFetch(pdfAt('https://plans.example.com/dl?id=3', { 'Content-Disposition': 'attachment; filename="../Smith <Home>.pdf"' }))
    expect((await fetchDrawing('https://plans.example.com/dl?id=3', f.fetch)).fileName).toBe('Smith Home.pdf')
    expect(cleanFileName('')).toBe('drawing.pdf')
    expect(cleanFileName('plans')).toBe('plans.pdf')
    expect(() => checkDrawingUrl('not a link')).toThrow(DrawingError)
  })
})

describe('drawing_upload_link and get_estimate', () => {
  it('links to the upload page for the ZIP, or the dealer\'s own page', async () => {
    const text = toolText(await callTool('drawing_upload_link', { postalCode: '84043' }, fakeFetch().fetch))
    expect(text).toContain('Upload page: https://mcp.mysolasta.com/drawing?zip=84043')
    const own = toolText(await callTool('drawing_upload_link', {}, fakeFetch().fetch, 'solasta'))
    expect(own).toContain('Upload page: https://mcp.mysolasta.com/d/solasta/drawing')
  })

  it('reads an estimate by its id', async () => {
    const f = fakeFetch(
      (url: URL) => url.pathname === '/api/public/solasta/estimates/MAPE%3A7%3Axyz' ? payload(drawingEstimate) : undefined,
      (url: URL) => url.pathname === '/api/public/solasta/profile' ? payload({ ...solasta, estimateValidityDays: 30, footprintUncertainty: 0.25, kmlUncertainty: 0.1, serviceAreas: [] }) : undefined)
    const text = toolText(await callTool('get_estimate', { estimateId: 'MAPE:7:xyz', dealer: 'solasta' }, f.fetch))
    expect(text).toContain('Estimated price: $9,100 to $11,150')
    expect(text).toContain('Solasta Lighting, Permanent rail')
    expect(text).toContain('Estimate MAPE:7:xyz')
  })

  it('says when an estimate is not found', async () => {
    const f = fakeFetch((url: URL) => url.pathname.startsWith('/api/public/solasta/estimates/')
      ? Response.json({ message: 'That estimate was not found.' }, { status: 404 }) : undefined)
    const result = await callTool('get_estimate', { estimateId: 'MAPE:0:none' }, f.fetch)
    expect(result.isError).toBe(true)
    expect(toolText(result)).toContain('That estimate was not found.')
  })
})

describe('drawing rate limit', () => {
  it('stops a caller that sends too many drawings', async () => {
    const { handleMcp } = await import('../src/index.js')
    const f = fakeFetch(dealers, pdfAt('https://plans.example.com/a.pdf'), drawingApi)
    const request = new Request('https://mcp.mysolasta.com/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Mcp-Protocol-Version': '2025-06-18' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'estimate_from_drawing', arguments: { drawingUrl: 'https://plans.example.com/a.pdf', postalCode: '84043' } } }),
    })
    const limited = { ...env, DRAWING_LIMITER: { limit: async () => ({ success: false }) } as unknown as RateLimit }
    const data = (await (await handleMcp(request, limited, undefined, '203.0.113.9', f.fetch)).json()) as any
    expect(data.result.content[0].text).toContain('Too many drawings')
    expect(f.calls.some(c => c.url.hostname === 'plans.example.com')).toBe(false)
  })
})

describe('upload page', () => {
  const upload = (fields: Record<string, string>, file?: { bytes: Uint8Array; name: string }, path = '/drawing') => {
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) form.set(k, v)
    if (file) form.set('file', new File([file.bytes], file.name, { type: 'application/pdf' }))
    return new Request(`https://mcp.mysolasta.com${path}?zip=84043`, { method: 'POST', body: form })
  }
  const options = (fetcher: typeof fetch, dealer?: string, allowed = true) => ({
    api: new SolastaApi(env, fetcher), dealer, defaultDealer: 'solasta', allowDrawing: async () => allowed,
  })

  it('shows the form with the ZIP filled in', async () => {
    const response = await handleUploadPage(new Request('https://mcp.mysolasta.com/drawing?zip=84043'), options(fakeFetch().fetch))
    const body = await response.text()
    expect(response.headers.get('Content-Type')).toContain('text/html')
    expect(response.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
    expect(body).toContain('enctype="multipart/form-data"')
    expect(body).toContain('name="zip" value="84043"')
  })

  it('prices the uploaded drawing and gives the estimate id to paste back', async () => {
    const f = fakeFetch(dealers, drawingApi)
    const response = await handleUploadPage(upload({ zip: '84043', city: 'Lehi', state: 'ut', street: '12 Elm St', front: 'left' },
      { bytes: PDF, name: 'C:\\plans\\Smith.pdf' }), options(f.fetch))
    const body = await response.text()

    expect(response.status).toBe(200)
    expect(body).toContain('Your estimate: $9,100 to $11,150')
    expect(body).toContain('My Solasta drawing estimate is MAPE:7:xyz (dealer solasta).')
    expect(body).toContain('Ask Solasta Lighting for a quote now')
    expect(body).toContain('street=12+Elm+St')
    expect(body).toContain('Read from the roof plan on page 2')
    const form = f.calls.find(c => c.url.pathname === '/api/public/solasta/drawing-estimates')!.body as FormData
    expect((form.get('file') as File).name).toBe('Smith.pdf')
    expect(form.get('front')).toBe('Left')
    expect(form.get('state')).toBe('UT')
  })

  it('sends a dealer page\'s drawings to that dealer', async () => {
    const f = fakeFetch(dealers, drawingApi)
    const response = await handleUploadPage(upload({ zip: '84043' }, { bytes: PDF, name: 'a.pdf' }, '/d/solasta/drawing'), options(f.fetch, 'solasta'))
    expect(response.status).toBe(200)
    expect(f.calls.some(c => c.url.pathname === '/api/public/solasta/drawing-estimates')).toBe(true)
  })

  it('refuses a file that is not a PDF and keeps what was typed', async () => {
    const f = fakeFetch(dealers, drawingApi)
    const response = await handleUploadPage(upload({ zip: '84043', city: 'Lehi <b>' }, { bytes: new TextEncoder().encode('GIF89a'), name: 'photo.gif' }), options(f.fetch))
    const body = await response.text()
    expect(response.status).toBe(400)
    expect(body).toContain('That file is not a PDF')
    expect(body).toContain('value="Lehi &lt;b&gt;"')
    expect(f.calls).toHaveLength(0)
  })

  it('says when no dealer serves the ZIP', async () => {
    const f = fakeFetch(dealers, drawingApi)
    const body = await (await handleUploadPage(upload({ zip: '10001' }, { bytes: PDF, name: 'a.pdf' }), options(f.fetch))).text()
    expect(body).toContain('No Solasta dealer serves ZIP 10001 yet')
    expect(f.calls.some(c => c.url.pathname.includes('drawing-estimates'))).toBe(false)
  })

  it('shows the API\'s reason on the form', async () => {
    const f = fakeFetch(dealers, (url: URL) => url.pathname === '/api/public/solasta/drawing-estimates'
      ? Response.json({ validationErrors: { file: ['The file could not be read as a PDF.'] } }, { status: 400 }) : undefined)
    const body = await (await handleUploadPage(upload({ zip: '84043' }, { bytes: PDF, name: 'a.pdf' }), options(f.fetch))).text()
    expect(body).toContain('The file could not be read as a PDF.')
  })

  it('stops a caller that sends too many drawings', async () => {
    const f = fakeFetch(dealers, drawingApi)
    const response = await handleUploadPage(upload({ zip: '84043' }, { bytes: PDF, name: 'a.pdf' }), options(f.fetch, undefined, false))
    expect(response.status).toBe(429)
    expect(f.calls).toHaveLength(0)
  })
})
