# Solasta Lighting plugin for Claude

Price permanent, app-controlled roofline lighting for a home or business, and ask the local Solasta dealer for a quote, from a conversation with Claude.

## Install

**Claude Code**

```
/plugin marketplace add SosaNuvol/solasta-dealer-mcp
/plugin install solasta@solasta-lighting
```

**claude.ai and Cowork**: go to Customize > Plugins > Add > Add marketplace, enter `SosaNuvol/solasta-dealer-mcp`, install **Solasta Lighting**, then connect the bundled **solasta-lighting** connector on the plugin's Connectors tab. It needs no sign-in.

## Use it

Ask Claude something like "What would permanent lights cost on my house at 123 Main St, Lehi, UT?", or run a skill directly:

| Skill | Does |
| --- | --- |
| `/solasta:estimate [address]` | Finds the dealer, gives a rough range from the address, shows products and colors, and offers a tighter estimate. |
| `/solasta:map-roofline [file.kml]` | Walks through dropping roofline pins in Google Earth, checks the KML and prices it (about ±10%). |
| `/solasta:quote-from-drawings [link]` | Prices the roof plan of an architectural drawing set (a vector PDF) from a public link or the upload page. |
| `/solasta:request-quote` | Collects and confirms contact details and sends the quote request to the dealer. |

Every price is an estimate range at retail prices. The dealer confirms the price after checking the roofline.

## Data

The plugin connects to the Solasta Lighting MCP server at `https://mcp.mysolasta.com/mcp`. It sends the address, ZIP code, roofline KML or drawing link you give it to price the estimate. When you ask for a quote, it sends your name, email, phone and address, and any estimate, KML or drawing, to your local Solasta dealer so they can contact you. The plugin itself stores nothing. See https://mysolasta.com for Solasta's privacy policy.
