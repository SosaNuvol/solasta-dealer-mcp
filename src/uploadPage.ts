// The drawing upload page (/drawing and /d/{dealer}/drawing). Some AI apps can't pass a file to an MCP server, so the
// assistant links here (drawing_upload_link): the person picks the PDF, the page sends it to the API like
// estimate_from_drawing does and shows the range with its estimate id, which the person pastes back into the chat.

import { ApiError, type Estimate, type SheetSide, type SolastaApi } from './api.js'
import { US_STATE, US_ZIP } from './contact.js'
import { cleanFileName, DrawingError, looksLikePdf, MAX_DRAWING_BYTES, MAX_DRAWING_MB } from './drawing.js'
import { describeError } from './errors.js'
import { describeEstimate, ICON_URL, withAddress } from './server.js'

export const UPLOAD_PATH = /^\/(?:d\/([a-z0-9-]{2,40})\/)?drawing\/?$/

/** Largest upload body: the PDF plus the form fields. */
export const MAX_UPLOAD_BODY_BYTES = MAX_DRAWING_BYTES + 64 * 1024

const SIDES: SheetSide[] = ['Bottom', 'Top', 'Left', 'Right']

export interface UploadOptions {
  api: SolastaApi
  /** Dealer from the path (/d/{dealer}/drawing). */
  dealer?: string
  defaultDealer: string
  /** Answers false when this caller sent too many drawings. */
  allowDrawing: () => Promise<boolean>
}

const html = (body: string, status = 200) => new Response(body, {
  status,
  headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; img-src https:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  },
})

export const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/** Answers GET (the form) and POST (the upload) on the upload page. */
export async function handleUploadPage(request: Request, options: UploadOptions): Promise<Response> {
  const url = new URL(request.url)
  if (request.method === 'GET' || request.method === 'HEAD') {
    const zip = url.searchParams.get('zip') ?? ''
    return html(page(form({ zip: US_ZIP.test(zip) ? zip.slice(0, 5) : '' })))
  }
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, POST' } })

  const length = Number(request.headers.get('Content-Length') ?? '0')
  if (length > MAX_UPLOAD_BODY_BYTES) return html(page(form({}, `The file is larger than ${MAX_DRAWING_MB} MB. Send only the roof plan and elevation sheets.`)), 413)
  if (!(await options.allowDrawing())) return html(page(form({}, 'Too many drawings from here. Please wait a minute and try again.')), 429)

  let data: FormData
  try { data = await request.formData() } catch { return html(page(form({}, 'The upload did not come through. Please try again.')), 400) }
  const field = (name: string) => { const v = data.get(name); return typeof v === 'string' ? v.trim() : '' }
  const values = { zip: field('zip'), city: field('city'), state: field('state').toUpperCase(), street: field('street'), front: field('front') }
  const retry = (message: string, status = 400) => html(page(form(values, message)), status)

  if (!US_ZIP.test(values.zip)) return retry('Please give the 5-digit ZIP code of the building.')
  if (values.state && !US_STATE.test(values.state)) return retry('Please give the state as two letters (UT).')
  const front = SIDES.find(s => s.toLowerCase() === values.front.toLowerCase()) ?? 'Bottom'
  const file = data.get('file')
  if (!file || typeof file === 'string' || file.size === 0) return retry('Please pick the PDF of your drawing set.')
  if (file.size > MAX_DRAWING_BYTES) return retry(`The file is larger than ${MAX_DRAWING_MB} MB. Send only the roof plan and elevation sheets.`, 413)
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (!looksLikePdf(bytes)) return retry('That file is not a PDF. Export the drawings to PDF from the design software (a scan or photo can\'t be measured).')

  try {
    const postalCode = values.zip.slice(0, 5)
    let slug = options.dealer
    let dealerName: string | undefined
    let outside = false
    const lookup = await options.api.findDealers(postalCode)
    if (slug) {
      const own = lookup.dealers.find(d => d.slug === slug)
      dealerName = own?.displayName
      outside = !own
    } else if (lookup.covered && lookup.dealers[0]) {
      slug = lookup.dealers[0].slug
      dealerName = lookup.dealers[0].displayName
    } else {
      return retry(`No Solasta dealer serves ZIP ${postalCode} yet. You can still leave your details with your AI assistant (request_quote), and Solasta Lighting will reach out when it can help.`)
    }
    dealerName ??= (await options.api.profile(slug).catch(() => undefined))?.displayName ?? slug

    const estimate = await options.api.drawingEstimate(slug, bytes, cleanFileName(file.name), {
      front, city: values.city || undefined, state: values.state || undefined, postalCode,
    })
    estimate.quoteUrl = withAddress(estimate.quoteUrl, { street: values.street, city: values.city, state: values.state, postalCode })
    return html(page(result(dealerName, slug, estimate, outside)))
  } catch (error) {
    if (error instanceof ApiError || error instanceof DrawingError) return retry(error.message, error instanceof ApiError && error.status >= 500 ? 502 : 400)
    console.error('Drawing upload failed', describeError(error))
    return retry('Something went wrong on our side. Please try again in a few minutes.', 500)
  }
}

function form(values: { zip?: string; city?: string; state?: string; street?: string; front?: string }, error?: string): string {
  const v = (name: keyof typeof values) => escapeHtml(values[name] ?? '')
  const side = (values.front ?? 'Bottom').toLowerCase()
  return `
  <h1>Price your lights from your drawings</h1>
  <p>Upload the architectural drawing set for your home or building (a PDF exported from CAD, Revit or Chief Architect, up to ${MAX_DRAWING_MB} MB). We find the roof plan, measure the roof edges at the printed scale and show a price range in a few seconds.</p>
  ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
  <form method="post" enctype="multipart/form-data">
    <label>Drawing set (PDF)<input type="file" name="file" accept="application/pdf,.pdf" required></label>
    <label>Street address <span class="hint">(optional)</span><input name="street" value="${v('street')}" maxlength="200" autocomplete="street-address"></label>
    <div class="row">
      <label>City <span class="hint">(optional)</span><input name="city" value="${v('city')}" maxlength="100" autocomplete="address-level2"></label>
      <label>State<input name="state" value="${v('state')}" maxlength="2" size="3" autocomplete="address-level1"></label>
      <label>ZIP code<input name="zip" value="${v('zip')}" required inputmode="numeric" pattern="\\d{5}(-\\d{4})?" maxlength="10" autocomplete="postal-code"></label>
    </div>
    <label>Street side of the roof plan sheet
      <select name="front">${SIDES.map(s => `<option value="${s}"${s.toLowerCase() === side ? ' selected' : ''}>${s === 'Bottom' ? 'Bottom (usual)' : s}</option>`).join('')}</select>
    </label>
    <button type="submit">Get my estimate</button>
  </form>
  <p class="hint">The drawing is kept with the estimate so the dealer can use it if you ask for a quote. A scan or a photo of the plans can't be measured.</p>`
}

function result(dealerName: string, slug: string, estimate: Estimate, outside: boolean): string {
  const handBack = `My Solasta drawing estimate is ${estimate.estimateId} (dealer ${slug}).`
  const lines = describeEstimate(dealerName, estimate).split('\n')
    .filter(line => !line.startsWith('To ask '))
    .map(line => `<p>${linkify(escapeHtml(line))}</p>`).join('')
  return `
  <h1>Your estimate: $${Math.round(estimate.lowTotal).toLocaleString('en-US')} to $${Math.round(estimate.highTotal).toLocaleString('en-US')}</h1>
  ${outside ? `<p class="error">${escapeHtml(dealerName)} does not list your ZIP code in its service area, so check with them before relying on this.</p>` : ''}
  <div class="handback">
    <p><strong>Paste this into your AI assistant</strong> so it can go over the estimate and ask ${escapeHtml(dealerName)} for a quote with your drawing:</p>
    <p><code id="handback">${escapeHtml(handBack)}</code> <button type="button" id="copy">Copy</button></p>
  </div>
  ${estimate.quoteUrl ? `<p><a class="button" href="${escapeHtml(estimate.quoteUrl)}" target="_blank" rel="noopener">Ask ${escapeHtml(dealerName)} for a quote now</a></p>` : ''}
  <section class="details">${lines}</section>
  <p><a href="">Price another drawing</a></p>
  <script>
    document.getElementById('copy').addEventListener('click', function () {
      var text = document.getElementById('handback').textContent
      navigator.clipboard.writeText(text).then(function () { document.getElementById('copy').textContent = 'Copied' })
    })
  </script>`
}

const linkify = (escaped: string) => escaped.replace(/https:\/\/[^\s<]+[^\s<.,)]/g, link => `<a href="${link}" target="_blank" rel="noopener">${link}</a>`)

function page(content: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Solasta Lighting: estimate from drawings</title>
<style>
  body { font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; margin: 0; background: #f6f6f4; color: #1d1d1f; }
  main { max-width: 640px; margin: 0 auto; padding: 24px 20px 48px; }
  header img { height: 40px; }
  h1 { font-size: 1.5rem; line-height: 1.25; margin: 20px 0 8px; }
  form { display: grid; gap: 14px; background: #fff; padding: 20px; border-radius: 12px; border: 1px solid #e2e2de; }
  label { display: grid; gap: 4px; font-weight: 600; font-size: .95rem; }
  input, select { font: inherit; padding: 8px 10px; border: 1px solid #c9c9c4; border-radius: 8px; background: #fff; }
  .row { display: grid; grid-template-columns: 2fr 1fr 1.3fr; gap: 10px; }
  button, .button { font: inherit; font-weight: 600; padding: 10px 16px; border: 0; border-radius: 8px; background: #1d1d1f; color: #fff; cursor: pointer; text-decoration: none; display: inline-block; }
  .hint { color: #66665f; font-weight: 400; font-size: .9rem; }
  .error { background: #fdecea; color: #8a1c12; padding: 10px 12px; border-radius: 8px; }
  .handback { background: #fff; border: 1px solid #e2e2de; border-radius: 12px; padding: 4px 16px; }
  code { font-size: .95rem; background: #f0f0ec; padding: 2px 6px; border-radius: 4px; word-break: break-all; }
  .details p { margin: 6px 0; }
  @media (max-width: 520px) { .row { grid-template-columns: 1fr; } }
</style>
</head>
<body><main>
  <header><img src="${ICON_URL}" alt="Solasta Lighting"></header>
  ${content}
</main></body>
</html>`
}
