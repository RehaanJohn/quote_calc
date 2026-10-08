# Deploy QuoteCalc and connect DreamForge

## Railway

1. Create a project/service from `RehaanJohn/quote_calc`, branch `main`. Use the repository root (`/`) as the root directory. Railway detects `Dockerfile`; `railway.toml` sets `/health` as the deployment healthcheck. Leave the start command empty so the Docker CMD runs.
2. Add these runtime variables:

```dotenv
CORS_ORIGINS=https://dreamforge3d.com,https://www.dreamforge3d.com,http://localhost:3000
MAX_CONCURRENT_SLICES=1
SLICE_TIMEOUT_MS=120000
```

Use exact frontend origins (scheme + hostname + port, without a trailing slash). Add a preview domain only if you need it. Railway supplies `PORT`; the image already sets `ORCA_BIN` and `ORCA_USE_XVFB`.

For the included direct browser integration, leave `QUOTE_API_TOKEN` unset. A bearer token must stay on a trusted server; setting it here would make the browser integration receive 401. CORS limits browser origins; it is not authentication. Use edge request limits for a public service to manage compute use.

3. Deploy. Start with one worker and monitor memory/CPU during actual slices. A reasonable initial test allocation is 2 GB RAM; increase it for larger models based on measurements.
4. In service Settings → Networking, choose Generate Domain and use the port the service listens on. Copy the generated HTTPS URL.
5. Check `https://YOUR-SERVICE.up.railway.app/health` and `/ready`, then run:

```sh
node scripts/smoke.js https://YOUR-SERVICE.up.railway.app
```

This generates a 20 mm cube and uploads it at all three supported layer heights. It verifies the real HTTP/slicer/parser/pricing path. `/ready` alone only checks readable presets. Compare a representative customer model against your desktop `fineeee` slice as well: estimates depend on supports, placement, and printer limits.

## Frontend

The local `dreamforge` app now uploads STL files directly from the browser to Railway. It debounces control changes, cancels obsolete requests, retries busy capacity, uses returned grams/runtime/pricing, and labels any fallback quote as an estimate. 3MF/OBJ/STEP continue through manual review and rough estimates. Backend STL uploads are limited to 50 MiB.

1. Publish the local frontend changes through its existing repository/deployment flow. Changed files are `src/components/Order.tsx`, `src/hooks/useSlicedQuote.ts`, and `src/lib/quoteApi.ts` (plus the optional test file). Existing package changes in the frontend were not made by this integration.
2. Add this variable in the frontend hosting project's environment settings:

```dotenv
NEXT_PUBLIC_QUOTE_API_URL=https://YOUR-SERVICE.up.railway.app
```

Use the origin only; the code appends `/api/quote/slice`. This is a public URL, not a secret.
3. Rebuild/redeploy the frontend. Next.js embeds `NEXT_PUBLIC_` values at build time. For local testing, put the same value (or `http://localhost:8080`) in `dreamforge/.env.local`, then restart `npm run dev`.
4. Upload an STL. The quote card should show progress, then a quote based on sliced material and print time. Change layer height/infill and confirm it recalculates. Change finish/color/quantity and confirm pricing changes. Disconnect the API and confirm the card labels the fallback as an estimate.

The API is advisory quoting only. Orders still go through the existing Supabase/EmailJS flow, and model storage is a separate follow-up. The admin pricing formula remains separate from the website-compatible service policy in `config/pricing.json`.

## Validation

- 23 backend tests cover API behavior, parsing, pricing, cleanup, and bundle import.
- Five frontend client tests cover multipart fields, result validation, errors, busy retries, and cancellation.
- Imported bundle sliced successfully using local macOS OrcaSlicer 2.3.2 at all three layer heights.
- Linux amd64 image built successfully and completed real HTTP slices with OrcaSlicer 2.4.2: Fine 5.48 g / 3,847 s; Standard 5.55 g / 2,656 s; Draft 5.60 g / 2,151 s. Allowed-browser CORS returned 200 and the correct origin; an unlisted origin returned 403.
- Frontend production build and focused TypeScript/lint checks for the new client/hook pass. The integration is committed locally as `7d3f2a5`; it has not been pushed to the frontend remote.
- Frontend full TypeScript check currently has unrelated existing errors in `BentoShowcase.tsx` and `ProjectsPage.tsx`; the new files passed their focused lint check.

## Official references

- [Railway Dockerfile builds](https://docs.railway.com/builds/dockerfiles)
- [Railway public networking](https://docs.railway.com/networking/public-networking)
- [Next.js public environment variables](https://nextjs.org/docs/app/guides/environment-variables)
