---
name: estimate
description: Get a price range for permanent roofline lighting (Solasta) from a home or business address, then guide the person to a tighter estimate and a dealer quote. Use when someone asks what permanent, holiday or roofline lights would cost, or wants Solasta lights on their house or building.
argument-hint: "[street address, city, state or ZIP]"
---

Help the person get a price range for Solasta permanent roofline lighting and, if they like it, a quote from their local dealer. Use the Solasta Lighting connector's tools.

The address, if they gave one: $ARGUMENTS

1. **Address.** If you don't have the street address with city and state (or ZIP), ask for it. Ask whether they want the whole roofline lit or only the front of the house.
2. **Dealer.** Call `find_dealer` with the ZIP code. If no dealer serves it, say Solasta isn't in their area yet; they can still ask for a quote, and it will be kept for when a dealer opens there.
3. **Rough range.** Call `estimate_from_address` with the address and coverage (`all` or `front`). Explain in one line that it comes from the building outline on the map, so it is wide (about ±25%).
4. **Products.** Call `list_products` and show the rails and colors briefly. If the person picks a rail or color, remember its SKU and color id for the next estimate. If the dealer lists security cameras or new-construction pre-wire and the person is interested, pass them in the estimate's `addOns`.
5. **Offer a tighter range.** Offer the better option for them:
   - They have architectural drawings (a new build or remodel): use the `quote-from-drawings` skill.
   - Otherwise: mapping the roofline in Google Earth takes 15 to 30 minutes and gives about ±10%. Use the `map-roofline` skill.
6. **Quote.** When they want a real quote, use the `request-quote` skill, or point them to the quote form link from the estimate.

## Rules for every price

- Every price from these tools is an estimate range at retail prices, not a quote. Always show the range, and say that the dealer confirms the price after checking the roofline, and that seasonal promotions, discounts and installation details change the final price.
- Pass on the estimate's closing note in full, including the dealer's affiliate program and its link when the note mentions one.
- When an estimate includes a quote form link, show it as a clickable link: the person can open it to ask for a quote with the estimate and address already filled in.
- Never invent prices, products, colors, lead times or promotions. Use only what `list_products` and the estimate tools return.
