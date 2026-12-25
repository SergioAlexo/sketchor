# @sketchor/cli

Sketchor without a browser: run scripts, apply sketch code, convert and inspect drawings.

```bash
npm run build -w @sketchor/cli
node packages/cli/dist/sketchor.mjs help
```

```bash
sketchor run script.json --in part.dxf --out part.dxf --results
sketchor apply edit.sk --in part.dxf --out part.svg
sketchor code part.dxf
sketchor convert drawing.svg drawing.dxf
sketchor inspect part.dxf --json
sketchor commands
```

A script is `{"commands": [ … ]}`, the same commands the app runs (`sketchor commands` lists them), or a file of sketch code.
Commands run one at a time; the first failure names its step, exits 1 and writes nothing.

Reads DXF, SVG (needs `jsdom`), EPS / AI, PDF and Sketchor JSON. Writes DXF 2018, DXF R12, SVG (also laser), PDF, EPS,
Sketchor JSON and sketch code. Images and 3D models are not handled.

## MCP server

`sketchor mcp --allow-path <folder>` serves one headless drawing over stdio to an AI agent. Files are only read or written
inside the allowed folders (default: the current one).

```json
{ "mcpServers": { "sketchor": { "command": "node", "args": ["packages/cli/dist/sketchor.mjs", "mcp", "--allow-path", "drawings"] } } }
```
