---
name: request-quote
description: Ask the local Solasta dealer for a firm quote on permanent roofline lighting, sending the person's contact details and any estimate, KML or drawings. Use when the person wants a quote, a visit, or to be contacted by a Solasta dealer.
---

Send the person's quote request to their Solasta dealer with the Solasta Lighting connector's `request_quote` tool. The dealer contacts them to confirm the roofline and give a firm price.

1. **Only when asked.** Call `request_quote` only after the person has said they want a quote.
2. **Collect the details.** First and last name, email, phone (optional but helps the dealer reach them), and the street address, city, state and ZIP of the building to light. Ask whether it's a home or a business (and the business name), and whether they prefer English or Spanish. Ask for anything missing. Don't guess or reuse details from elsewhere without asking.
3. **Text messages.** Ask whether they want text messages about their quote. Set `smsConsent` to true only if they say yes.
4. **Attach what you have.** Include the `estimateId` of the latest estimate in this conversation, a referral code if they have one, and short notes (timeline, colors, questions) if they mentioned any. An estimate from a KML or a drawing set keeps the file, so send the KML only if they made one that isn't in an estimate.
   If the home is being built, add `newConstruction` with what they know: builder, subdivision, lot number, and the expected framing and completion dates (YYYY-MM-DD).
5. **Confirm.** Show the details back to them and ask them to confirm before you send.
6. **Send and report.** Call `request_quote` and tell them what the tool says happens next. If the estimate had a quote form link, mention they can also use it.

Never promise a price, an install date or a discount. The dealer confirms the price after checking the roofline.
