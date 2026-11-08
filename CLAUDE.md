# Stikka-Server

## Brand colors

Palette from `Styleguide.pdf` (p. 4). Themes in `frontend/public/themes/`
are the six pairs from pp. 5-7 (pink, green, ice, autumn, yellow, lavender), plus five dark variants on the styleguide black (night-pink, night-green, night-ice, night-yellow, night-lavender);
each sets `--theme-bg` / `--theme-fg` and derives the other tokens with
`color-mix()`. Palette reference:

| Variable               | Value     | Notes                       |
| ---------------------- | --------- | --------------------------- |
| `--color-dark`         | `#001300` |                             |
| `--color-neutral`      | `#ebedf0` |                             |
| `--color-primary`      | `#75b44b` | green                       |
| `--color-additional-01`| `#15ada3` | teal                        |
| `--color-additional-02`| `#9fa4e8` | periwinkle                  |
| `--color-additional-03`| `#c892d6` | lilac                       |
| `--color-additional-04`| `#ee5da2` | pink  |
| `--color-additional-05`| `#ea6f82` | coral                       |
| `--color-additional-06`| `#f88a30` | orange                      |
| `--color-additional-07`| `#ffbc40` | yellow                      |

## Fonts

- Titles: Jersey 10 (`--font-display`)
- Body: Hack (`--font-mono`)
- Files live in `frontend/public/fonts/`.
