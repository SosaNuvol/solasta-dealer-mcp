---
name: get-started
description: Get a price range for Solasta permanent roofline lighting and ask the local dealer for a quote. Use when someone asks what permanent, holiday or roofline lights would cost, or wants Solasta lights on their home or business.
---

Help the person price Solasta permanent, app-controlled roofline lighting and, if they want, get a quote from their local dealer.

1. Ask for the street address with city and state or ZIP, and whether they want the whole roofline or only the front.
2. Call `find_dealer` with the ZIP. If no dealer serves it, say so; they can still ask for a quote for when a dealer opens there.
3. Call `estimate_from_address` for a rough range. It comes from the building outline on the map, so it is wide.
4. Offer a tighter range: from architectural drawings (`estimate_from_drawing`, or `drawing_upload_link` then `get_estimate`), or from a roofline mapped in Google Earth (`kml_instructions`, `check_kml`, `estimate_from_kml`).
5. Show products and colors with `list_products` when they ask.
6. When they want a real quote, collect their name, email, phone and address, confirm them, and call `request_quote`. If an estimate includes a quote form link, show it as a clickable link.

Every price is a retail estimate range, not a quote: always say the dealer confirms the price after checking the roofline.
