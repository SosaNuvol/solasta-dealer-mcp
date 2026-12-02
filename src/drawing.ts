// Getting an architectural drawing set (PDF) to the API. AI apps can't all hand a file to a remote MCP server, so a
// drawing comes as a link the Worker downloads (a link the person shares, or the download link ChatGPT passes for a
// file the person attached), or through the upload page (src/uploadPage.ts). The API reads the roof plan.

import { describeError } from './errors.js'

/** Largest drawing set accepted (the API takes up to 50 MB; a vector drawing set is usually 1 to 20 MB). */
export const MAX_DRAWING_BYTES = 45 * 1024 * 1024
export const MAX_DRAWING_MB = MAX_DRAWING_BYTES / (1024 * 1024)

/** A problem with the drawing the person can fix; the message says how. */
export class DrawingError extends Error {}

export interface Drawing {
  bytes: Uint8Array
  fileName: string
}

/** True when the bytes start like a PDF ("%PDF-", allowing a few junk bytes before it as PDF readers do). */
export function looksLikePdf(bytes: Uint8Array): boolean {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024))
  return head.includes('%PDF-')
}

/**
 * Turns a share link into a direct download link where the service is known (Google Drive and Dropbox share pages are
 * HTML, not the file). Other links are used as given.
 */
export function directDownloadUrl(link: URL): URL {
  const host = link.hostname.toLowerCase()
  if (host === 'drive.google.com') {
    const id = /^\/file\/d\/([\w-]+)/.exec(link.pathname)?.[1] ?? link.searchParams.get('id')
    if (id) return new URL(`https://drive.google.com/uc?export=download&id=${encodeURIComponent(id)}`)
  }
  if (host === 'www.dropbox.com' || host === 'dropbox.com') {
    const direct = new URL(link)
    direct.searchParams.delete('dl')
    direct.searchParams.set('dl', '1')
    return direct
  }
  return link
}

/** Refuses links the Worker should not fetch: not https, with credentials, or to an IP address or local name. */
export function checkDrawingUrl(value: string): URL {
  let url: URL
  try { url = new URL(value.trim()) } catch { throw new DrawingError('The drawing link is not a valid web address.') }
  if (url.protocol !== 'https:') throw new DrawingError('The drawing link must start with https://.')
  if (url.username || url.password) throw new DrawingError('The drawing link must not contain a user name or password.')
  const host = url.hostname.toLowerCase()
  if (/^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('[') || !host.includes('.') ||
    host.endsWith('.local') || host.endsWith('.internal') || host === 'localhost')
    throw new DrawingError('The drawing link must be a public web address (not an IP address or a local name).')
  return url
}

/** Downloads a drawing set from a public https link, at most MAX_DRAWING_BYTES, and checks it is a PDF. */
export async function fetchDrawing(link: string, fetcher: typeof fetch, fileName?: string): Promise<Drawing> {
  const url = directDownloadUrl(checkDrawingUrl(link))
  let response: Response
  try {
    response = await fetcher(url, {
      headers: { Accept: 'application/pdf, application/octet-stream;q=0.9, */*;q=0.1' },
      signal: AbortSignal.timeout(30000),
      redirect: 'follow',
    })
  } catch (error) {
    console.error('Drawing download failed', { host: url.hostname, ...describeError(error) })
    throw new DrawingError('The drawing could not be downloaded from that link. Check that it opens without signing in.')
  }
  if (!response.ok) {
    throw new DrawingError(response.status === 401 || response.status === 403 || response.status === 404
      ? 'The drawing link needs a sign-in or no longer works. Share it so anyone with the link can open it, or use the upload page (drawing_upload_link).'
      : `The drawing could not be downloaded (the site answered ${response.status}).`)
  }
  const declared = Number(response.headers.get('Content-Length') ?? '0')
  if (declared > MAX_DRAWING_BYTES) throw new DrawingError(`The drawing is larger than ${MAX_DRAWING_MB} MB. Send only the roof plan and elevation sheets.`)

  const bytes = await readAtMost(response, MAX_DRAWING_BYTES)
  if (!looksLikePdf(bytes)) {
    const type = response.headers.get('Content-Type') ?? ''
    throw new DrawingError(type.includes('html')
      ? 'That link opens a web page, not the PDF itself. Use a direct download link, or the upload page (drawing_upload_link).'
      : 'The drawing must be a PDF exported from the design software (CAD, Revit, Chief Architect); that file is not a PDF.')
  }
  return { bytes, fileName: cleanFileName(fileName ?? fileNameFrom(response, url)) }
}

async function readAtMost(response: Response, limit: number): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array(await response.arrayBuffer())
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      void reader.cancel()
      throw new DrawingError(`The drawing is larger than ${MAX_DRAWING_MB} MB. Send only the roof plan and elevation sheets.`)
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return bytes
}

function fileNameFrom(response: Response, url: URL): string {
  const disposition = response.headers.get('Content-Disposition') ?? ''
  const named = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1] ?? /filename="?([^";]+)"?/i.exec(disposition)?.[1]
  if (named) { try { return decodeURIComponent(named) } catch { return named } }
  return url.pathname.split('/').pop() || 'drawing.pdf'
}

/** A plain file name ending in .pdf, without folders or odd characters. */
export function cleanFileName(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? '').replace(/[^\w .()-]/g, '').trim().slice(0, 100)
  if (!base) return 'drawing.pdf'
  return /\.pdf$/i.test(base) ? base : `${base}.pdf`
}
