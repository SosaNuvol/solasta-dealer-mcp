---
name: map-roofline
description: Walk someone through mapping their roofline in Google Earth as a KML file, check it, and price Solasta permanent lighting from it. Use when the person wants a tighter estimate than the address gives, or has a roofline KML or Google Earth pins to price.
argument-hint: "[path to a .kml file, if they have one]"
---

Help the person map their roofline as a KML file and get a tighter price range from it (about ±10%). Use the Solasta Lighting connector's tools.

A KML file they named, if any: $ARGUMENTS

1. **Instructions.** If they don't have a KML yet, ask whether they'll use a computer or a phone, then call `kml_instructions` with that device and show the steps as written. The pin names matter: the dealer's tools read them to measure each side.
2. **Get the file.** When they have the KML, get its full text: read the file if they gave you a path or attached it, or ask them to paste it.
3. **Check it.** Call `check_kml` with the text. Show the feet by side and each problem in plain words. If there are problems, help them fix the pins and check again. Don't price a KML with unconnected pins without telling them the range may be off.
4. **Price it.** Call `estimate_from_kml` with the KML text and their ZIP code (and the street, which only fills in the quote form link). Add the rail SKU, color and add-ons they picked from `list_products`, if any.
5. **Quote.** Offer to ask the dealer for a quote with the `request-quote` skill. Send the KML with the request so the dealer gets it as a draft measurement.

## Rules for every price

- Every price from these tools is an estimate range at retail prices, not a quote. Always show the range, and say that the dealer confirms the price after checking the roofline, and that seasonal promotions, discounts and installation details change the final price.
- Pass on the estimate's closing note in full, including the dealer's affiliate program and its link when the note mentions one.
- When an estimate includes a quote form link, show it as a clickable link: the person can open it to ask for a quote with the estimate and address already filled in.
- Never invent prices, products, colors, lead times or promotions. Use only what `list_products` and the estimate tools return.
