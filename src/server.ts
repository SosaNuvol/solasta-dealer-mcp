import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { ApiError, type DealerSummary, type DrawingTakeoff, type Estimate, type EstimateRequest, type SolastaApi } from './api.js'
import { describeError } from './errors.js'
import { emailProblem, phoneProblem, US_STATE, US_ZIP } from './contact.js'
import { DrawingError, fetchDrawing, MAX_DRAWING_MB } from './drawing.js'
import { type Coverage, footprintFeet, FootprintError, FRONT_SHARE } from './footprint.js'
import { KML_GUIDE_URI, kmlGuide } from './kmlGuide.js'

export const SERVER_NAME = 'solasta-dealer-mcp'
export const SERVER_VERSION = '1.2.0'
export const WEBSITE_URL = 'https://mysolasta.com'
/** The Solasta logo as the website serves it. The file name carries a build hash, so update it if the website's logo changes. */
export const ICON_URL = 'https://www.mysolasta.com/assets/solasta-logo-BBo8bzlH.svg'

/** Largest KML text accepted from an AI client (a home has a few dozen pins; this leaves lots of room). */
export const MAX_KML_CHARS = 500_000

export interface ServerOptions {
  api: SolastaApi
  /** Dealer slug from the URL (/d/{dealer}/mcp). Without it, tools find the dealer from the ZIP code. */
  dealer?: string
  /** Dealer that keeps quote requests from addresses no dealer serves. */
  defaultDealer: string
  /** Answers false when this caller sent too many quote requests. */
  allowQuoteRequest: () => Promise<boolean>
  /** Answers false when this caller sent too many drawings. */
  allowDrawing?: () => Promise<boolean>
  /** This server's own origin (https://mcp.mysolasta.com), for links to the drawing upload page. */
  publicOrigin?: string
  fetcher?: typeof fetch
}

const INSTRUCTIONS = `Solasta Lighting and its dealers design and install permanent, app-controlled LED lights on the rooflines of homes and businesses.
Use these tools to help a person get a price range and ask the dealer for a quote:
1. Find the dealer for their ZIP code (find_dealer), unless this server is already for one dealer.
2. Give a quick rough range from their address (estimate_from_address), and offer a tighter one from a roofline KML (kml_instructions, check_kml, estimate_from_kml).
   If they have architectural drawings (plans for a new build or remodel), offer an estimate from the drawing set's roof plan: estimate_from_drawing takes a link to the PDF or, in ChatGPT, the PDF they attach. When you can't pass the file, give them the upload page link (drawing_upload_link) and read the result with get_estimate once they paste its estimate id.
   Dealers that list them also offer security cameras and, for a home being built, a pre-wire done while it is framed: add them to an estimate's addOns from list_products when the person is interested.
3. When they want a real quote, collect their name, email, phone and address and call request_quote (with newConstruction when the home is being built). When an estimate includes a quote form link, always show it as a clickable link: the person can open it instead to fill in the dealer's quote form with the estimate and address already filled in.
Every price here is an estimate at retail prices, not a quote. Always show the range and say the dealer confirms the price after checking the roofline: seasonal promotions, discounts and installation details change the final price. Pass on the estimate's closing note in full, including the dealer's affiliate program and its link when the note mentions one.
Never invent prices, products or colors: use list_products and the estimate tools.`

const SMS_CONSENT_TEXT = (dealer: string) =>
  `I agree to receive text messages from ${dealer} about my lighting quote. Message and data rates may apply. Reply STOP to opt out.`

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`
const text = (value: string): CallToolResult => ({ content: [{ type: 'text', text: value }] })
const failure = (value: string): CallToolResult => ({ content: [{ type: 'text', text: value }], isError: true })

const dealerArg = z.string().trim().min(2).max(40).optional()
  .describe('Dealer slug from find_dealer. Leave out to use the dealer for the postal code.')
const zipArg = z.string().trim().regex(/^\d{5}(-\d{4})?$/, 'A 5-digit US ZIP code')
const kmlArg = z.string().min(50).max(MAX_KML_CHARS).describe('The full text of the KML file (Google Earth export).')
const skuArg = z.string().trim().min(1).max(50).optional().describe('Rail product SKU from list_products. Leave out for the dealer\'s standard rail.')
const variantArg = z.number().int().positive().optional().describe('Color (variant) stockItemId from list_products, if the person picked one.')
const addOnsArg = z.array(z.object({ sku: z.string().trim().min(1).max(50), quantity: z.number().int().min(1).max(20) })).max(10).optional()
  .describe('Add-ons, camera parts or pre-wire from list_products the person wants, with quantities. A pre-wire priced per foot runs along the roofline, so its quantity is ignored.')
const dateArg = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'A date as YYYY-MM-DD')
const estimateIdArg = z.string().trim().min(4).max(100).regex(/^[\w:.-]+$/, 'An estimate id such as MAPE:...')

export function buildServer(options: ServerOptions): McpServer {
  const { api, dealer: fixedDealer, defaultDealer } = options
  const fetcher = options.fetcher ?? fetch
  const server = new McpServer(
    {
      name: SERVER_NAME, version: SERVER_VERSION, title: 'Solasta Lighting estimates', websiteUrl: WEBSITE_URL,
      icons: [{ src: ICON_URL, mimeType: 'image/svg+xml', sizes: ['any'] }],
    },
    { instructions: INSTRUCTIONS },
  )

  /** The dealer for a tool call: the URL's, the one asked for, or the first that serves the ZIP. */
  async function resolveDealer(asked: string | undefined, postalCode: string | undefined): Promise<{ dealer?: DealerSummary | { slug: string; displayName: string }; covered: boolean }> {
    if (fixedDealer) {
      if (!postalCode) return { dealer: { slug: fixedDealer, displayName: fixedDealer }, covered: true }
      const lookup = await api.findDealers(postalCode.slice(0, 5))
      const own = lookup.dealers.find(d => d.slug === fixedDealer)
      return { dealer: own ?? { slug: fixedDealer, displayName: fixedDealer }, covered: !!own }
    }
    if (asked) return { dealer: { slug: asked.toLowerCase(), displayName: asked }, covered: true }
    if (!postalCode) return { covered: false }
    const lookup = await api.findDealers(postalCode.slice(0, 5))
    return { dealer: lookup.dealers[0], covered: lookup.covered && lookup.dealers.length > 0 }
  }

  const guard = async (work: () => Promise<CallToolResult>): Promise<CallToolResult> => {
    try { return await work() } catch (error) {
      if (error instanceof ApiError || error instanceof FootprintError || error instanceof DrawingError) return failure(error.message)
      console.error('Tool failed', describeError(error))
      return failure('Something went wrong on our side. Please try again in a few minutes.')
    }
  }

  const notServed = (postalCode: string) =>
    text(`No Solasta dealer serves ZIP ${postalCode} yet. The person can still leave their details with request_quote, and Solasta Lighting will reach out if it can help or when a dealer opens nearby.`)

  // ---- find_dealer -------------------------------------------------------------------------------------------
  server.registerTool('find_dealer', {
    title: 'Find the dealer for a ZIP code',
    description: 'Lists the Solasta dealers that install in a US ZIP code, with their website and phone.',
    inputSchema: { postalCode: zipArg },
    annotations: { title: 'Find the dealer for a ZIP code', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, ({ postalCode }) => guard(async () => {
    const lookup = await api.findDealers(postalCode.slice(0, 5))
    if (!lookup.covered || lookup.dealers.length === 0) return notServed(postalCode)
    const lines = lookup.dealers.map(d =>
      `- ${d.displayName} (dealer: "${d.slug}")${d.websiteUrl ? `, ${d.websiteUrl}` : ''}${d.phone ? `, ${d.phone}` : ''}${d.description ? `\n  ${d.description}` : ''}`)
    return text(`Dealers that serve ZIP ${lookup.postalCode}:\n${lines.join('\n')}`)
  }))

  // ---- get_dealer_info ---------------------------------------------------------------------------------------
  server.registerTool('get_dealer_info', {
    title: 'About the dealer',
    description: 'The dealer\'s contact details, where it installs, and how its estimates work.',
    inputSchema: fixedDealer ? {} : { dealer: z.string().trim().min(2).max(40).describe('Dealer slug from find_dealer.') },
    annotations: { title: 'About the dealer', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, (args: { dealer?: string }) => guard(async () => {
    const slug = fixedDealer ?? args.dealer!
    const p = await api.profile(slug)
    const areas = p.serviceAreas.length > 0 ? p.serviceAreas.map(a => (a.length === 3 ? `${a}xx` : a)).join(', ') : 'not listed'
    return text([
      `${p.displayName}${p.description ? `: ${p.description}` : ''}`,
      p.websiteUrl ? `Website: ${p.websiteUrl}` : '',
      p.phone ? `Phone: ${p.phone}` : '',
      p.email ? `Email: ${p.email}` : '',
      `Installs in ZIP codes: ${areas}`,
      `Estimates: from an address alone they can be off by about ${Math.round(p.footprintUncertainty * 100)}%; from a roofline KML, about ${Math.round(p.kmlUncertainty * 100)}%. An estimate is good for ${p.estimateValidityDays} days. The dealer confirms the price after checking the roofline.`,
    ].filter(Boolean).join('\n'))
  }))

  // ---- list_products ------------------------------------------------------------------------------------------
  server.registerTool('list_products', {
    title: 'Products and colors',
    description: 'The dealer\'s products with list prices: lighting rails priced per foot (with their colors), add-ons, camera system parts, new-construction pre-wire, fixed costs, and current public promotions.',
    inputSchema: fixedDealer ? {} : { dealer: dealerArg, postalCode: zipArg.optional() },
    annotations: { title: 'Products and colors', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, (args: { dealer?: string; postalCode?: string }) => guard(async () => {
    const { dealer, covered } = await resolveDealer(args.dealer, args.postalCode)
    if (!dealer) return args.postalCode && !covered ? notServed(args.postalCode) : failure('Give the ZIP code or the dealer so I know whose prices to show.')
    const c = await api.catalog(dealer.slug)
    const item = (i: { sku: string; name: string; unit: string; price: number; variants: { stockItemId: number; name: string; priceAdder: number }[] }) => {
      const colors = i.variants.length === 0 ? '' : `\n  Colors: ${i.variants.map(v => `${v.name} (id ${v.stockItemId}${v.priceAdder ? `, +${money(v.priceAdder)}` : ''})`).join(', ')}`
      return `- ${i.name} [${i.sku}]: ${money(i.price)} per ${i.unit === 'ft' ? 'foot' : 'item'}${colors}`
    }
    const sections = [
      c.rails.length ? `Rails (priced per foot of roofline):\n${c.rails.map(item).join('\n')}` : '',
      c.addOns.length ? `Add-ons:\n${c.addOns.map(item).join('\n')}` : '',
      c.cameras?.length ? `Security cameras (camera system parts):\n${c.cameras.map(item).join('\n')}` : '',
      c.preWire?.length ? `New construction pre-wire (done while the house is framed; paid first, the lights when installed):\n${c.preWire.map(item).join('\n')}` : '',
      c.fixedItems.length ? `Fixed costs that apply to some homes (gables, dormers, extra height):\n${c.fixedItems.map(item).join('\n')}` : '',
      c.promotions.length ? `Current promotions:\n${c.promotions.map(p => `- ${p.name}: ${money(p.amountPerFoot)} off per foot${p.endDate ? ` until ${p.endDate.slice(0, 10)}` : ''}`).join('\n')}` : '',
    ].filter(Boolean)
    return text(`${dealer.displayName} list prices (before tax):\n\n${sections.join('\n\n')}`)
  }))

  // ---- estimate_from_address ---------------------------------------------------------------------------------
  server.registerTool('estimate_from_address', {
    title: 'Rough estimate from an address',
    description: `A quick, rough price range from the address alone: the building's outline from map data gives its perimeter. Use coverage "front" when the person only wants the front of the house (counted as ${Math.round(FRONT_SHARE * 100)}% of the perimeter). The range is wide; offer estimate_from_kml for a tighter one.`,
    inputSchema: {
      address: z.string().trim().min(8).max(200).describe('Street address with city and state, or ZIP: "123 Main St, Lehi, UT 84043".'),
      coverage: z.enum(['all', 'front']).default('all').describe('"all" sides of the roofline, or the "front" only.'),
      productSku: skuArg,
      variantStockItemId: variantArg,
      addOns: addOnsArg,
      ...(fixedDealer ? {} : { dealer: dealerArg }),
    },
    annotations: { title: 'Rough estimate from an address', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, (args: { address: string; coverage: Coverage; productSku?: string; variantStockItemId?: number; addOns?: { sku: string; quantity: number }[]; dealer?: string }) => guard(async () => {
    const footprint = await footprintFeet(args.address, args.coverage, fetcher)
    const { address } = footprint
    const { dealer, covered } = await resolveDealer(args.dealer, address.postalCode)
    if (!dealer) return notServed(address.postalCode ?? 'for that address')
    const estimate = await api.estimate(dealer.slug, {
      source: 'Footprint', feet: footprint.feet, productSku: args.productSku, variantStockItemId: args.variantStockItemId, addOns: args.addOns,
      city: address.city, state: address.state, postalCode: address.postalCode,
    })
    estimate.quoteUrl = withAddress(estimate.quoteUrl, { street: address.street, city: address.city, state: address.state, postalCode: address.postalCode })
    const notes = [
      `Address found: ${address.matchedAddress}.`,
      `Building outline from ${footprint.source}${footprint.containsAddress ? '' : ' (the nearest building to the address point; check it is the right one)'}: about ${Math.round(footprint.perimeterFeet)} ft around${args.coverage === 'front' ? `, about ${Math.round(footprint.feet)} ft counted for the front` : ''}.`,
      covered ? '' : `${dealer.displayName} does not list ZIP ${address.postalCode} in its service area, so check with them before relying on this.`,
    ]
    return text(describeEstimate(dealer.displayName, estimate, notes.filter(Boolean)))
  }))

  // ---- kml_instructions --------------------------------------------------------------------------------------
  server.registerTool('kml_instructions', {
    title: 'How to map a roofline',
    description: 'Step-by-step instructions for dropping roofline pins in Google Earth and exporting them as a KML file, named so the dealer can measure them.',
    inputSchema: { device: z.enum(['desktop', 'phone']).optional().describe('What the person will use, if known.') },
    annotations: { title: 'How to map a roofline', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, ({ device }) => Promise.resolve(text(kmlGuide(device))))

  server.registerResource('roofline-kml-guide', KML_GUIDE_URI, {
    title: 'How to map a roofline in Google Earth', mimeType: 'text/markdown',
    description: 'Pin naming rules and Google Earth steps for a roofline KML.',
  }, uri => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: kmlGuide(undefined) }] }))

  // ---- check_kml ----------------------------------------------------------------------------------------------
  server.registerTool('check_kml', {
    title: 'Check a roofline KML',
    description: 'Reads a roofline KML the way the installer\'s tools do: the pins, the lit runs and their feet by side, and plain-language problems to fix. Nothing is saved.',
    inputSchema: { kml: kmlArg, ...(fixedDealer ? {} : { dealer: dealerArg }) },
    annotations: { title: 'Check a roofline KML', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, (args: { kml: string; dealer?: string }) => guard(async () => {
    const check = await api.checkKml(fixedDealer ?? args.dealer ?? defaultDealer, args.kml)
    const locations = check.locations.map(l => `- ${l.location}: ${l.feet.toFixed(1)} ft`).join('\n')
    const warnings = check.warnings.length ? `\nThings to fix or check:\n${check.warnings.slice(0, 15).map(w => `- ${w}`).join('\n')}${check.warnings.length > 15 ? `\n- ...and ${check.warnings.length - 15} more` : ''}` : '\nNo problems found.'
    return text([
      `${check.documentName ? `"${check.documentName}": ` : ''}${check.pinCount} pins, ${check.segmentCount} segments.`,
      check.railFeet > 0 ? `Lit roofline by side (before the installer's 10% allowance):\n${locations}\nTotal: ${check.railFeet.toFixed(1)} ft` : 'No lit stretch was found yet: mark where each run starts (LEC) and ends (REC).',
      warnings,
      check.isUsable ? 'This file can be used for an estimate (estimate_from_kml).' : 'Fix the problems above before asking for an estimate from this file.',
    ].join('\n'))
  }))

  // ---- estimate_from_kml --------------------------------------------------------------------------------------
  server.registerTool('estimate_from_kml', {
    title: 'Estimate from a roofline KML',
    description: 'A tighter price range from the person\'s roofline KML (check it with check_kml first). Needs the ZIP code for the right dealer and sales tax.',
    inputSchema: {
      kml: kmlArg,
      postalCode: zipArg,
      city: z.string().trim().min(2).max(100).optional(),
      state: z.string().trim().toUpperCase().regex(US_STATE, 'Two-letter state').optional(),
      street: z.string().trim().min(3).max(200).optional().describe('The street address ("123 Main St"), if the person gave it. Only fills in the quote form link.'),
      productSku: skuArg,
      variantStockItemId: variantArg,
      addOns: addOnsArg,
      ...(fixedDealer ? {} : { dealer: dealerArg }),
    },
    annotations: { title: 'Estimate from a roofline KML', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, (args: { kml: string; postalCode: string; city?: string; state?: string; street?: string; productSku?: string; variantStockItemId?: number; addOns?: { sku: string; quantity: number }[]; dealer?: string }) => guard(async () => {
    const { dealer, covered } = await resolveDealer(args.dealer, args.postalCode)
    if (!dealer) return notServed(args.postalCode)
    const request: EstimateRequest = {
      source: 'Kml', kml: args.kml, productSku: args.productSku, variantStockItemId: args.variantStockItemId, addOns: args.addOns,
      city: args.city, state: args.state, postalCode: args.postalCode,
    }
    const estimate = await api.estimate(dealer.slug, request)
    estimate.quoteUrl = withAddress(estimate.quoteUrl, { street: args.street, city: args.city, state: args.state, postalCode: args.postalCode })
    const notes = covered ? [] : [`${dealer.displayName} does not list ZIP ${args.postalCode} in its service area, so check with them before relying on this.`]
    return text(describeEstimate(dealer.displayName, estimate, notes))
  }))

  // ---- estimate_from_drawing ----------------------------------------------------------------------------------
  const origin = (options.publicOrigin ?? 'https://mcp.mysolasta.com').replace(/\/+$/, '')
  const uploadLink = (dealer: string | undefined, postalCode: string | undefined) => {
    const url = new URL(dealer ? `${origin}/d/${encodeURIComponent(dealer)}/drawing` : `${origin}/drawing`)
    if (postalCode) url.searchParams.set('zip', postalCode.slice(0, 5))
    return url.toString()
  }

  server.registerTool('estimate_from_drawing', {
    title: 'Estimate from architectural drawings',
    description: `A price range in seconds from an architectural drawing set (a PDF exported from CAD, Revit or Chief Architect, not a scan): the roof plan is found and measured at its printed scale, outer roof edge and raised roof edges. Give the drawing as drawingUrl, a public https link to the PDF (Google Drive and Dropbox share links work when anyone with the link can open them), or as drawing, the file the person attached in ChatGPT. Up to ${MAX_DRAWING_MB} MB. If you can't pass the file, use drawing_upload_link instead.`,
    inputSchema: {
      drawingUrl: z.string().trim().url().max(2000).optional().describe('Public https link to the drawing set PDF.'),
      drawing: z.object({
        download_url: z.string().url().max(4000),
        file_id: z.string().max(200),
        file_name: z.string().max(200).optional(),
        mime_type: z.string().max(100).optional(),
      }).passthrough().optional().describe('The PDF the person attached (ChatGPT passes it as a file with a download_url).'),
      postalCode: zipArg,
      city: z.string().trim().min(2).max(100).optional(),
      state: z.string().trim().toUpperCase().regex(US_STATE, 'Two-letter state').optional(),
      street: z.string().trim().min(3).max(200).optional().describe('The street address ("123 Main St"), if the person gave it. Only fills in the quote form link.'),
      page: z.number().int().min(1).max(200).optional().describe('Page number of the roof plan, only if the person says which; it is found by its title otherwise.'),
      scale: z.string().trim().min(1).max(40).optional().describe('The roof plan\'s scale, only if the person says it is not the printed one: as printed (1/4" = 1\'-0") or feet per inch (4).'),
      front: z.enum(['Bottom', 'Top', 'Left', 'Right']).optional().describe('Which side of the roof plan sheet faces the street; Bottom unless the person says otherwise.'),
      productSku: skuArg,
      variantStockItemId: variantArg,
      addOns: addOnsArg,
      ...(fixedDealer ? {} : { dealer: dealerArg }),
    },
    annotations: { title: 'Estimate from architectural drawings', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    _meta: { 'openai/fileParams': ['drawing'] },
  }, (args: {
    drawingUrl?: string; drawing?: { download_url: string; file_name?: string; mime_type?: string }; postalCode: string; city?: string; state?: string; street?: string
    page?: number; scale?: string; front?: 'Bottom' | 'Top' | 'Left' | 'Right'; productSku?: string; variantStockItemId?: number
    addOns?: { sku: string; quantity: number }[]; dealer?: string
  }) => guard(async () => {
    const link = args.drawing?.download_url ?? args.drawingUrl
    if (!link) {
      return failure(`I need the drawing set: a public https link to the PDF, or the PDF itself. If you can't pass it, give the person this upload page instead: ${uploadLink(fixedDealer ?? args.dealer, args.postalCode)}`)
    }
    if (options.allowDrawing && !(await options.allowDrawing())) return failure('Too many drawings from here. Please wait a minute and try again.')
    const { dealer, covered } = await resolveDealer(args.dealer, args.postalCode)
    if (!dealer) return notServed(args.postalCode)
    const file = await fetchDrawing(link, fetcher, args.drawing?.file_name)
    const estimate = await api.drawingEstimate(dealer.slug, file.bytes, file.fileName, {
      page: args.page, scale: args.scale, front: args.front, productSku: args.productSku, variantStockItemId: args.variantStockItemId,
      addOns: formAddOns(args.addOns),
      city: args.city, state: args.state, postalCode: args.postalCode,
    })
    estimate.quoteUrl = withAddress(estimate.quoteUrl, { street: args.street, city: args.city, state: args.state, postalCode: args.postalCode })
    const notes = covered ? [] : [`${dealer.displayName} does not list ZIP ${args.postalCode} in its service area, so check with them before relying on this.`]
    return text(describeEstimate(dealer.displayName, estimate, notes)
      + '\nIf they ask for a quote, pass this estimateId to request_quote so the dealer gets the drawing too.')
  }))

  // ---- drawing_upload_link ------------------------------------------------------------------------------------
  server.registerTool('drawing_upload_link', {
    title: 'Upload page for drawings',
    description: 'A link to a page where the person uploads their architectural drawing set (PDF) and sees the estimate right away. Use it when you can\'t pass the file to estimate_from_drawing. The page shows an estimate id; ask the person to paste it back, then read it with get_estimate.',
    inputSchema: { postalCode: zipArg.optional(), ...(fixedDealer ? {} : { dealer: dealerArg }) },
    annotations: { title: 'Upload page for drawings', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, (args: { postalCode?: string; dealer?: string }) => guard(async () => {
    const link = uploadLink(fixedDealer ?? args.dealer?.toLowerCase(), args.postalCode)
    return text([
      `Upload page: ${link}`,
      `Show it as a clickable link. The person picks the PDF of their drawing set (up to ${MAX_DRAWING_MB} MB, exported from the design software, not a scan) and gets the price range on the page in a few seconds.`,
      'The page gives an estimate id. When they paste it here, call get_estimate with it to go over the estimate and, if they want, request_quote with the same estimateId so the dealer gets the drawing.',
    ].join('\n'))
  }))

  // ---- get_estimate -------------------------------------------------------------------------------------------
  server.registerTool('get_estimate', {
    title: 'Look up an estimate',
    description: 'An estimate already made, by its estimate id (for example one the person got on the drawing upload page). Give the dealer the page showed, if any.',
    inputSchema: { estimateId: estimateIdArg, ...(fixedDealer ? {} : { dealer: dealerArg }) },
    annotations: { title: 'Look up an estimate', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, (args: { estimateId: string; dealer?: string }) => guard(async () => {
    const slug = fixedDealer ?? args.dealer ?? defaultDealer
    const estimate = await api.getEstimate(slug, args.estimateId)
    const profile = await api.profile(slug).catch(() => undefined)
    return text(describeEstimate(profile?.displayName ?? slug, estimate))
  }))

  // ---- request_quote ------------------------------------------------------------------------------------------
  server.registerTool('request_quote', {
    title: 'Ask the dealer for a quote',
    description: 'Sends the person\'s details to the dealer, who will contact them to confirm the roofline and give a firm quote. Only call it after the person has asked for a quote and confirmed their details. Set smsConsent to true only if the person explicitly agreed to receive text messages.',
    inputSchema: {
      firstName: z.string().trim().min(1).max(50),
      lastName: z.string().trim().min(1).max(50),
      email: z.string().trim().max(254),
      phone: z.string().trim().max(30).optional(),
      address1: z.string().trim().min(3).max(200).describe('Street address of the building to light.'),
      city: z.string().trim().min(2).max(100),
      state: z.string().trim().toUpperCase().regex(US_STATE, 'Two-letter state'),
      postalCode: zipArg,
      projectType: z.enum(['Residential', 'Business']).default('Residential'),
      businessName: z.string().trim().max(100).optional(),
      language: z.enum(['en', 'es']).default('en'),
      smsConsent: z.boolean().default(false).describe('True only if the person said yes to text messages about their quote.'),
      estimateId: z.string().trim().max(100).optional().describe('estimateId from an estimate tool, so the dealer sees what the person was shown. For an estimate from drawings, the dealer also gets the drawing set.'),
      kml: kmlArg.optional().describe('The roofline KML, if the person made one and it is not already in the estimate. An estimate from estimate_from_kml or estimate_from_drawing keeps its KML or drawing set, so with its estimateId there is no need to send it again. The dealer gets it as a draft measurement.'),
      notes: z.string().trim().max(1000).optional().describe('Anything else the person wants the dealer to know (timeline, colors, questions).'),
      referralCode: z.string().trim().max(50).optional().describe('A referral code, if the person has one.'),
      newConstruction: z.object({
        builderName: z.string().trim().max(150).optional().describe('The builder or general contractor.'),
        subdivision: z.string().trim().max(100).optional(),
        lotNumber: z.string().trim().max(30).optional(),
        expectedFramingDate: dateArg.optional().describe('When framing is expected (the pre-wire visit), YYYY-MM-DD.'),
        expectedCompletionDate: dateArg.optional().describe('When the house is expected to be finished (the light installation), YYYY-MM-DD.'),
      }).optional().describe('Only when the home is being built (new construction). Every field is optional; give what the person knows.'),
      ...(fixedDealer ? {} : { dealer: dealerArg }),
    },
    annotations: { title: 'Ask the dealer for a quote', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, (args: {
    firstName: string; lastName: string; email: string; phone?: string; address1: string; city: string; state: string; postalCode: string
    projectType: 'Residential' | 'Business'; businessName?: string; language: 'en' | 'es'; smsConsent: boolean; estimateId?: string
    kml?: string; notes?: string; referralCode?: string; dealer?: string
    newConstruction?: { builderName?: string; subdivision?: string; lotNumber?: string; expectedFramingDate?: string; expectedCompletionDate?: string }
  }) => guard(async () => {
    const emailIssue = emailProblem(args.email)
    if (emailIssue) return failure(emailIssue)
    if (args.phone && phoneProblem(args.phone)) return failure(phoneProblem(args.phone)!)
    if (args.smsConsent && !args.phone) return failure('A phone number is needed for text messages.')
    if (!US_ZIP.test(args.postalCode)) return failure('Please give a 5-digit ZIP code.')
    const building = args.newConstruction
    if (building?.expectedFramingDate && building.expectedCompletionDate && building.expectedCompletionDate < building.expectedFramingDate)
      return failure('The completion date cannot be before the framing date.')
    if (!(await options.allowQuoteRequest())) return failure('Too many quote requests from here. Please wait a minute and try again.')

    const { dealer, covered } = await resolveDealer(args.dealer, args.postalCode)
    const target = dealer && covered ? dealer : { slug: fixedDealer ?? defaultDealer, displayName: dealer?.displayName ?? 'Solasta Lighting' }
    const outOfArea = !dealer || !covered
    const result = await api.requestQuote(target.slug, {
      firstName: args.firstName, lastName: args.lastName, email: args.email.trim(), phone: args.phone,
      businessName: args.businessName, address1: args.address1, city: args.city, state: args.state, postalCode: args.postalCode,
      projectType: args.projectType, language: args.language,
      smsConsent: args.smsConsent, smsConsentText: args.smsConsent ? SMS_CONSENT_TEXT(target.displayName) : undefined,
      estimateId: args.estimateId, kml: args.kml, notes: args.notes, referralCode: args.referralCode, outOfArea,
      newConstruction: building,
    })
    return text([
      result.message,
      `Reference: ${result.reference}.`,
      result.measurementAttached
        ? `${args.kml ? 'The roofline KML' : 'The roofline from the estimate (its KML or drawing set)'} was attached, so the dealer can review it before calling.`
        : '',
      outOfArea ? 'This address is outside the areas our dealers list today, so Solasta Lighting will reach out if it can help.' : '',
    ].filter(Boolean).join('\n'))
  }))

  // ---- prompt ------------------------------------------------------------------------------------------------
  server.registerPrompt('plan_my_lights', {
    title: 'Plan my lights',
    description: 'Walks through getting a permanent lighting estimate and asking for a quote.',
    argsSchema: { address: z.string().optional().describe('The address of the home or business, if known.') },
  }, ({ address }) => ({
    messages: [{
      role: 'user',
      content: {
        type: 'text',
        text: `I'm interested in permanent roofline lighting${address ? ` for ${address}` : ''}. Help me get a price range and, if I like it, ask for a quote. `
          + 'Start with a rough estimate from my address, show me the products and colors, then offer to help me map my roofline for a tighter estimate, '
          + 'or to price it from my architectural drawings if I have them.',
      },
    }],
  }))

  return server
}

/** Add-ons as the drawing estimate form takes them: `SKU:quantity` separated by commas. */
export function formAddOns(items: { sku: string; quantity: number }[] | undefined): string | undefined {
  return items?.length ? items.map(a => `${a.sku}:${a.quantity}`).join(',') : undefined
}

/** The quote form link with the person's address added, so the form opens with it filled in. */
export function withAddress(quoteUrl: string | null | undefined, address: { street?: string; city?: string; state?: string; postalCode?: string }): string | null | undefined {
  if (!quoteUrl) return quoteUrl
  let url: URL
  try { url = new URL(quoteUrl) } catch { return quoteUrl }
  const fields: [string, string | undefined][] = [['street', address.street], ['city', address.city], ['state', address.state], ['zip', address.postalCode]]
  for (const [name, value] of fields) if (value?.trim()) url.searchParams.set(name, value.trim())
  return url.toString()
}

const SOURCE_TEXT: Record<string, string> = {
  Footprint: 'rough, from the building outline',
  Kml: 'from the roofline KML',
  Typed: 'from the feet given',
  Drawing: 'from the roof plan of the drawings',
}

/** The roof plan reading, in a few lines: page and scale, the edges measured, feet by side and the roof heights. */
export function describeDrawing(d: DrawingTakeoff): string[] {
  const sides = d.locations.map(l => `${l.location} ${Math.round(l.feet)} ft`).join(', ')
  const levels = d.levels.slice(0, 6).map(l => `${l.name} ${formatFeet(l.feet)}`).join(', ')
  return [
    `Read from the roof plan on page ${d.pageNumber} at ${d.scaleText}: outer roof edge ${Math.round(d.outlineFeet)} ft`
      + (d.raisedRunCount > 0 ? `, plus ${Math.round(d.raisedFeet)} ft of raised roof edges (${d.raisedRunCount} ${d.raisedRunCount === 1 ? 'run' : 'runs'})` : '')
      + `${d.front !== 'Bottom' ? `; the ${d.front.toLowerCase()} of the sheet taken as the street side` : ''}.`,
    sides ? `By side: ${sides}.` : '',
    levels ? `Roof heights on the drawings: ${levels}.` : '',
  ].filter(Boolean)
}

const formatFeet = (feet: number) => {
  const whole = Math.floor(feet)
  const inches = Math.round((feet - whole) * 12)
  return inches === 12 ? `${whole + 1}' 0"` : `${whole}' ${inches}"`
}

export function describeEstimate(dealerName: string, e: Estimate, notes: string[] = []): string {
  const feet = Math.abs(e.highFeet - e.lowFeet) < 1 ? `${Math.round(e.feet)} ft` : `${Math.round(e.lowFeet)} to ${Math.round(e.highFeet)} ft`
  return [
    `Estimated price: ${money(e.lowTotal)} to ${money(e.highTotal)}, including ${(e.taxRate * 100).toFixed(2)}% sales tax.`,
    `${dealerName}, ${e.productName}${e.variantName ? ` in ${e.variantName}` : ''}, about ${feet} of roofline (${SOURCE_TEXT[e.source] ?? 'from the feet given'}, +/-${Math.round(e.uncertainty * 100)}%).`,
    ...(e.drawing ? describeDrawing(e.drawing) : []),
    e.promotion ? `Includes the ${e.promotion.name} promotion (${money(e.promotion.amountPerFoot)} off per foot).` : '',
    e.monthlyFrom ? `Financing from about ${money(e.monthlyFrom.amount)}/month over ${e.monthlyFrom.termMonths} months${e.monthlyFrom.label ? ` (${e.monthlyFrom.label})` : ''}, subject to approval.` : '',
    ...notes,
    ...e.warnings.map(w => `Note: ${w}`),
    `Estimate ${e.estimateId}, good until ${e.validUntil.slice(0, 10)}. ${e.disclaimer}`,
    e.quoteUrl ? `To ask ${dealerName} for a quote with this estimate attached, open: ${e.quoteUrl}` : '',
  ].filter(Boolean).join('\n')
}
