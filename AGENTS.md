<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## Cross-Origin Isolation

This project does NOT need COOP/COEP headers. The FFmpeg WASM converter uses
single-threaded `@ffmpeg/core` 0.12.10 which does not require
SharedArrayBuffer. The headers were removed in the security hardening pass
(Dec 2026). `public/coi-serviceworker.js` is a self-unregister stub left in
place until all returning visitors have cleared the old worker scope.
