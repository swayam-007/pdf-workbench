# PDF Workbench — browser beta

All PDF bytes are processed by a Web Worker on the visitor's device. No server endpoint, analytics, file upload, account or storage is used by the browser application. Source: AGPL-3.0-only; see ../LICENSE. MuPDF.js is an AGPL/commercial dual-licensed dependency; pdf-lib and Vite are MIT licensed. Dependency source is available from their package repositories.

Run with Node 22: npm install, npm test, npm run dev. Production: npm run build (tests must pass first); publish dist/ as static files. Cloudflare Pages: root directory browser, build command npm run build, output directory dist. Do not use a Python backend for this edition.

The test suite is a gate, not certification. Initial verification checks extracted text/positions, decoded images and placements, page geometry, selected annotation/link/form properties, and 72 DPI pixel comparisons. It cannot guarantee every internal PDF object, raw image encoding, digital signature or metadata remains identical. Browser memory can prevent processing the maximum 200-page/256-MiB document. Scanned numbering not supported. Signature fields do not block removal. Editing may invalidate cryptographic signatures even if the visible signature is preserved. Retain originals. Test real-world representative synthetic documents before announcing production availability.

The older Railway Python implementation remains in the repository root; it is separate from this browser edition.
