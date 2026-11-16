# deep-sveltekit

Static analysis for SvelteKit projects. One command, one HTML file.

```bash
npx deep-sveltekit ./src
```

Parses JavaScript, TypeScript and Svelte (markup included), resolves `$lib`, `kit.alias`, tsconfig paths, `#imports`, `import.meta.glob` and barrel re-exports, and generates a self-contained interactive report.

## What you get

- **Tree** — file explorer with complexity, coupling, and function counts inline
- **Treemap** — file sizes as nested rectangles, click to drill down
- **Routes** — every route with method badges you can filter, `[[optional]]`, `[id=matcher]` and `+page@` included
- **Insights** — health score, risk hotspots, circular deps, dead exports, exports only tests use, orphans, broken imports, copied code, duplicate import paths, import/export mismatches

A file that fails to parse doesn't stop the scan. It shows up in the report with the reason and line.

Copied code is matched on structure, so a block copied and renamed still counts. Translation tables and import lists are left out.

Everything in a single HTML file that loads nothing from the network.

## Usage

```bash
npx deep-sveltekit ./src                    # scan and open
npx deep-sveltekit ./src -o report.html     # custom output
npx deep-sveltekit ./src -f json            # JSON output
npx deep-sveltekit ./src --no-open          # don't open browser
npx deep-sveltekit ./src --depth 3          # stop three folders down
npx deep-sveltekit ./src --framework generic        # skip SvelteKit detection
npx deep-sveltekit ./src --clone-min-tokens 100     # only bigger copies, 0 turns it off
```

`-v` prints the version, `-h` the help.

## API

```js
import { analyze } from 'deep-sveltekit';

const report = await analyze('./src', { cloneMinTokens: 100 });
```

Options are the same as the CLI flags: `depth`, `framework`, `cloneMinTokens`.

Needs Node.js 26 or newer.

## License

MIT
