# quote_calc

Standalone DreamForge quote API. Upload an STL, slice it with OrcaSlicer, and price the slicer's material and runtime estimates in INR. These remain predictions, not measured print results.

## Status

The service, parsing, pricing, cache, and Docker/Railway configuration are implemented. The supplied Ender-5 S1 0.4 mm nozzle bundle is now imported, using the selected `fineeee` process and PLA `main` filament. These presets are included in the Docker image. DreamForge frontend integration is implemented locally and uses `NEXT_PUBLIC_QUOTE_API_URL`; its deployment must be updated separately. The admin app is not connected.

Initial uploads are STL only (maximum 50 MiB). 3MF/OBJ/STEP support is deferred until model import and preset override behavior can be validated. Quantity prices repeated single-model print runs, not a packed multi-copy plate.

## Local development

Requires Node.js 22 or newer.

```sh
npm ci
cp .env.example .env
npm test
npm start
```

`GET /health` checks HTTP liveness. `GET /ready` checks that all three sets of presets are installed and readable; it does not run OrcaSlicer. A missing slicer executable is reported when a slice is requested.

For local macOS use, set `ORCA_BIN` to the installed OrcaSlicer executable, and `ORCA_USE_XVFB=false`. The container uses its AppRun entrypoint with `xvfb-run`.

## Calibrated presets

The supplied bundle has been resolved against the installed OrcaSlicer 2.3.2 Creality vendor profiles. All qualities use the selected `fineeee` process with its three walls, automatic tree supports, and top-surface ironing. The derived Standard and Draft profiles change only layer height to match the existing frontend controls. Source and metadata adjustments are recorded in `presets/provenance.json`.

To import a replacement bundle:

```sh
node scripts/import-presets.js /path/to/printer.orca_printer \
  /path/to/OrcaSlicer/profiles/Creality fineeee 'Creality Generic PLA- main'
```

The importer reads JSON as configuration data, resolves inheritance, and normalizes preset type/origin metadata required by the CLI. It does not extract or execute archive contents. If replacing files manually, include complete inherited settings: files containing a nonempty `inherits` property are rejected to avoid relying on an unspecified local preset registry.

Place them at these paths, or change `presets/manifest.json`:

- `presets/machine/default.json`: calibrated machine and nozzle settings
- `presets/filament/pla.json`: PLA density, temperature, flow, and speed limits
- `presets/process/fine.json`: 0.12 mm process
- `presets/process/standard.json`: 0.20 mm process
- `presets/process/draft.json`: 0.28 mm process

The API applies requested infill and layer height; support generation, orientation, wall count, and other settings come from these presets. Uploads are kept in a unique temporary directory and deleted after each job. Preset snapshots make cache keys reflect the settings actually used.

## API

```sh
curl http://localhost:8080/api/quote/slice \
  -F file=@model.stl \
  -F infill=20 \
  -F layer_height=0.20mm \
  -F filament_color=black \
  -F 'finish=Standard Raw Print' \
  -F quantity=1
```

Defaults match that request. Accepted fields:

| Field | Values |
| --- | --- |
| `file` | One nonempty STL |
| `infill` | Integer 0–100 |
| `layer_height` | `0.12mm`, `0.20mm`, `0.28mm` |
| `filament_color` | `black`, `white`, `grey`, `special` |
| `finish` | `Standard Raw Print`, `Hand-Sanded & Smoothed`, `Primer Coated & Ready to Paint` |
| `quantity` | Integer 1–100 |

Success returns `success`, `cached`, `metrics` (`filament_grams`, `print_time_seconds`, `print_time_hours`, `print_time_formatted`), `pricing` (`currency`, `policy_version`, `unit_price`, `subtotal`, `shipping`, `total`, `breakdown`), and accepted `settings`. Metrics describe one uploaded model; pricing includes quantity.

Errors return `{ "success": false, "error": { "code": "...", "message": "..." } }`. Statuses include 400 for invalid fields, 413 for oversized files, 415 for unsupported formats, 422 for invalid geometry/slice failure, 429 for busy capacity, 503 for missing presets/executable, 504 for timeout, and 502 for unreadable slicer estimates. Retry 429 after the `Retry-After` interval.

## Pricing policy

`config/pricing.json` is the single source of truth within this service, initially matching the website formula: ₹6.50/g, ₹25/hour, ₹75 preparation per unit, ₹90 sanding or ₹160 priming, ₹60 custom color. Fine/standard/draft multipliers are 1.25/1/0.85. Unit price is rounded before quantity; shipping is ₹79 unless subtotal is strictly above ₹1,200.

The layer multiplier is retained for website compatibility in addition to actual sliced runtime. Confirm this commercial policy before launch. The admin app currently uses a different formula; its Supabase rates are not automatically synced. Reload the service after changing pricing, and update its policy version.

## Runtime and cache

`MAX_CONCURRENT_SLICES` (default 1) bounds concurrent uploads and native slicing jobs. Excess requests receive 429. Each job has a 120-second default timeout; the entire child process group is killed on timeout. SHA-256 keys include model bytes, infill, layer height, and preset contents. Only successful slicing metrics are cached; finish, quantity, and color pricing is calculated fresh. The bounded in-memory cache expires after one hour and is lost on restart.

`CORS_ORIGINS` is a comma-separated exact origin allowlist. Requests without an Origin header are allowed. CORS is not authentication. For a trusted server proxy, set `QUOTE_API_TOKEN` and send `Authorization: Bearer ...`; never put this token in the frontend. A directly public browser endpoint should sit behind request rate limiting at the deployment edge.

## Docker and Railway

The Dockerfile pins OrcaSlicer 2.4.2's official Ubuntu 24.04 x86_64 AppImage and verifies its published SHA-256. It runs as a non-root user and extracts the AppImage so FUSE mounting is unnecessary.

```sh
docker build --platform linux/amd64 -t quote-calc .
docker run --rm --platform linux/amd64 -p 8080:8080 \
  -e CORS_ORIGINS=http://localhost:3000 \
  quote-calc
```

Presets are already included. Connect this repository to Railway, choose the Dockerfile build, and set `CORS_ORIGINS` for your actual frontend domains. Railway injects `PORT`; `/health` is the configured liveness probe. Verify `/ready`, then slice a known model and compare grams/time with the desktop slicer before enabling frontend quotes. Start with one concurrent job and size memory/CPU from measurements.

A real local smoke test passed with macOS OrcaSlicer 2.3.2 and temporary, flattened bundled Ender-5 S1/PLA profiles: a generated 20 mm cube at 20% infill and 0.20 mm layers returned 4.28 g and 1,541 seconds through the service parser. Increasing infill to 50% returned 6.31 g and 2,336 seconds, confirming the CLI override changes the slice. These bundled profiles were used only for validation and are not production calibration. The imported bundle was also sliced locally: Fine returned 5.48 g / 3,880 s; Standard 5.55 g / 2,689 s; Draft 5.59 g / 2,176 s. The Linux 2.4.2 image built successfully and completed all three real HTTP quotes; results are recorded in `DEPLOYMENT.md`. API tests inject a test slicer and do not establish prediction accuracy for your printer.

## Deployment and frontend connection

Follow [DEPLOYMENT.md](./DEPLOYMENT.md) for Railway variables, a deployed-model smoke test, and the frontend environment setting.

## References

- [OrcaSlicer CLI](https://github.com/OrcaSlicer/OrcaSlicer/wiki/cli_mode)
- [CLI loading and output options](https://github.com/OrcaSlicer/OrcaSlicer/wiki/cli_misc)
- [Official 2.4.2 release assets and checksums](https://github.com/OrcaSlicer/OrcaSlicer/releases/expanded_assets/v2.4.2)
- [3MF metadata implementation](https://github.com/OrcaSlicer/OrcaSlicer/blob/main/src/libslic3r/Format/bbs_3mf.cpp)
