---
name: quote-from-drawings
description: Price Solasta permanent roofline lighting from an architectural drawing set (PDF roof plan) for a new build or remodel, then ask the dealer for a quote. Use when the person mentions house plans, blueprints, architectural or construction drawings, a roof plan, or a builder's PDF.
argument-hint: "[public link to the drawing set PDF]"
---

Help the person get a price range from the roof plan in their architectural drawing set. Use the Solasta Lighting connector's tools.

A link they gave, if any: $ARGUMENTS

1. **What works.** The drawing set must be a PDF exported from the design software (CAD, Revit, Chief Architect), with a sheet titled ROOF PLAN and a printed scale. A scan or a photo has no lines to measure. Files can be up to 45 MB; if it's bigger, ask for only the roof plan and elevation sheets.
2. **ZIP code.** Ask for the ZIP code of the building, so the right dealer and sales tax are used.
3. **Send the drawing.** The connector can't read a file from this conversation or from the person's computer, so pick one way:
   - **A public link.** If the PDF is on Google Drive or Dropbox (shared so anyone with the link can open it) or any public https link, call `estimate_from_drawing` with `drawingUrl` and the ZIP code.
   - **The upload page.** Otherwise call `drawing_upload_link` with the ZIP code and show the link as a clickable link. The person uploads the PDF there and sees the estimate. Ask them to paste back the estimate id the page shows (it starts with MAPE), then call `get_estimate` with it, and the dealer the page named, if any.
   If the dealer lists new-construction pre-wire in `list_products` (done while the house is framed), offer it and pass it in `addOns`; a per-foot pre-wire is priced on the roof edge feet.
   Pass `page`, `scale` or `front` only if the person says the roof plan is on a certain page, the scale isn't the printed one, or the street isn't at the bottom of the sheet.
4. **Show the result.** Show the range, the page and scale read, and the feet by side. If the reading looks wrong to the person (wrong page or scale), try again with `page` or `scale`.
5. **Quote.** Offer to ask the dealer for a quote with the `request-quote` skill. Include the estimate id: the dealer then also gets the drawing set. For a new build, include the builder and expected framing and completion dates as `newConstruction`.

## Rules for every price

- Every price from these tools is an estimate range at retail prices, not a quote. Always show the range, and say that the dealer confirms the price after checking the roofline, and that seasonal promotions, discounts and installation details change the final price.
- Pass on the estimate's closing note in full, including the dealer's affiliate program and its link when the note mentions one.
- When an estimate includes a quote form link, show it as a clickable link: the person can open it to ask for a quote with the estimate and address already filled in.
- Never invent prices, products, colors, lead times or promotions. Use only what `list_products` and the estimate tools return.
