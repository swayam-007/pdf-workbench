# PDF Workbench

Free PDF page-number removal, insertion, replacement and document integrity comparison. No subscriptions.

## License
PDF Workbench is licensed under the GNU Affero General Public License, version 3 only (AGPL-3.0-only). See [LICENSE](LICENSE). Provided without warranty. PyMuPDF, including MuPDF, is a separately copyrighted dependency available under AGPL or a commercial license; see https://pymupdf.readthedocs.io/en/latest/about.html. Gunicorn is separately licensed under the MIT license. Dependencies and their respective licenses are not relicensed by this repository.

## Run locally
Install Python and dependencies: `python -m pip install -r requirements.txt`. Set the environment variable `PDF_PROCESSING_ENABLED=1` for local testing and run `python app.py`. Open http://127.0.0.1:8080.

## Railway
The deployment configuration is in railway.toml. Public preview defaults to processing disabled. Do not enable public uploads until source access, security, privacy and spending limits have been reviewed. No database is required.

## Limits and verification
Maximum 200 pages and 256 MiB per PDF; 240-second worker timeout. Only recognized standalone page-number text is edited. New numbering requires a clear bottom-right footer. Verification checks page geometry, text, embedded images, links, annotations, form fields and 72-DPI rendered pixels outside numbering areas. No guarantee of byte-identical files or exhaustive preservation of all PDF internals. Scanned page numbers and signed documents are not supported for editing. Keep original files and use the local version for sensitive PDFs. No confidential project documents should be committed here.

## Corresponding source
All application source and build configuration are in this repository. For the code running on a hosted instance, see the repository and deployment revision. Preserve license notices when modifying or redistributing.
