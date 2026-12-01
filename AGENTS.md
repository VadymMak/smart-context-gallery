<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## HTTP Header Safety

Never interpolate an R2 key, a file name or a folder name into an HTTP
header value, an S3 Metadata field, or anything else that becomes a header.
Those values are Unicode; headers are Latin-1, and the conversion throws.
Use the helpers in `src/lib/http.ts`.

## Cross-Origin Isolation

This project does NOT need COOP/COEP headers. The FFmpeg WASM converter uses
single-threaded `@ffmpeg/core` 0.12.10 which does not require
SharedArrayBuffer. The headers were removed in the security hardening pass
(Dec 2026). `public/coi-serviceworker.js` is a self-unregister stub left in
place until all returning visitors have cleared the old worker scope.
