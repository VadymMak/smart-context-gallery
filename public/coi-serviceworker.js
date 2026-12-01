// Self-unregistering stub.
// The previous COOP/COEP worker had scope "/" and intercepted every request on
// the origin, including streamed file downloads from the API routes. Its error
// path resolved respondWith() with undefined, which the browser reports as a
// network error. COOP/COEP for the converter comes from vercel.json headers
// instead. Keep this stub deployed until existing registrations have cleared,
// then delete the file and this reference.
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await self.registration.unregister();
      const clients = await self.clients.matchAll({ type: 'window' });
      clients.forEach((client) => client.navigate(client.url));
    })(),
  );
});
