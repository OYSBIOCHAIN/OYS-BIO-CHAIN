# OYS BIO CHAIN logo package

The OYS BIO CHAIN name and logo are trademarks of OysBio. They are not covered by the MIT licence of the code in this
repository; use them only to refer to OysBio Chain, unchanged.

## Colours

| Name | Hex | Use |
| --- | --- | --- |
| Forest | `#072E2B` | dark grounds |
| Teal | `#0C5F5A` | the theme colour of oys.bio |
| Ivory | `#F3F7EE` | light grounds |
| Lime | `#B9F055` | small accent only (the diamond in the symbol) |

## Folders

| Folder | Content |
| --- | --- |
| `svg/` | The main format for the web: sharp at any size, transparent background. The lettering is converted to outlines, so no font is needed |
| `png/` | Transparent PNG fallbacks for social media, token listings and e-mail; the number in a file name is its width in pixels |
| `favicon/` | Browser tab and phone home-screen icons |

## Versions

| Version | Use |
| --- | --- |
| `on-dark` | dark grounds (ivory symbol, lime accent) |
| `on-light` | light grounds (forest symbol, teal accent) |
| `mono-forest` | one colour, for light grounds |
| `mono-white` | one colour, for photos or coloured grounds |

## On a website

```html
<img src="/svg/oys-bio-chain-logo-horizontal-on-dark.svg" alt="OYS BIO CHAIN" height="40">

<link rel="icon" href="/favicon/favicon.ico" sizes="any">
<link rel="icon" href="/favicon/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/favicon/apple-touch-icon.png">
```

## Rules

- Keep clear space around the logo of at least half the height of the symbol.
- No shadow, glow, gradient or 3D effect.
- Do not change the letter spacing or the proportions of the symbol.
- Do not use the horizontal logo narrower than 140 px; below that, use the symbol alone.
