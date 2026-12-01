import { NextRequest } from 'next/server';
import { extractRawThumbnail, toWebpPreview } from '@/lib/raw-thumb';
import { getShareById, isShareExpired } from '@/lib/shares';
import { r2, BUCKET } from '@/lib/r2';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { IMAGE_EXTS, RAW_EXTS } from '@/lib/file-types';

export const maxDuration = 60;

function toArrayBuffer(u8: Uint8Array<ArrayBufferLike>): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

function disposition(key: string, contentType: string, download: boolean): string | undefined {
  if (!download) return undefined;
  const ext = contentType === 'image/jpeg' ? '.jpg' : '.webp';
  const name = (key.split('/').pop() ?? 'preview').replace(/\.[^.]+$/, ext);
  const ascii = name.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const keyParam = req.nextUrl.searchParams.get('key');

  const share = await getShareById(id);
  if (!share || isShareExpired(share)) {
    return new Response('Not found', { status: 404 });
  }

  // Folder share: key param required, must be within the shared folder
  // Single-file share: use share.fileKey directly, no key param needed
  let key: string;
  if (share.fileType === 'folder') {
    if (!keyParam || !share.folderPath) return new Response('Missing key', { status: 400 });
    if (!keyParam.startsWith(share.folderPath)) return new Response('Forbidden', { status: 403 });
    key = keyParam;
  } else {
    if (!share.fileKey) return new Response('Not found', { status: 404 });
    key = share.fileKey;
  }

  const ext     = key.split('.').pop()?.toLowerCase() ?? '';
  const isRaw   = RAW_EXTS.has(ext);
  const download = req.nextUrl.searchParams.get('download') === '1';
  if (!IMAGE_EXTS.has(ext) && !isRaw) {
    return new Response('Not an image', { status: 400 });
  }

  // ── Cache check: _previews/ first, then _thumbs/ fallback ──────────────
  const previewKey = `_previews/${key}.webp`;
  const thumbKey   = `_thumbs/${key}.webp`;
  const thumbJpeg  = `_thumbs/${key}.jpg`;

  const cacheKeys = isRaw
    ? [previewKey, thumbKey, thumbJpeg]
    : [previewKey, thumbKey];

  for (const cacheKey of cacheKeys) {
    try {
      const cached = await r2.send(new GetObjectCommand({ Bucket: BUCKET, Key: cacheKey }));
      if (cached.Body) {
        const contentType = cacheKey.endsWith('.jpg') ? 'image/jpeg' : 'image/webp';
        const etag = cached.ETag ?? `"${cacheKey}"`;
        const disp = disposition(key, contentType, download);
        return new Response(cached.Body.transformToWebStream(), {
          headers: {
            'Content-Type': contentType,
            'Cache-Control': 'public, max-age=604800, stale-while-revalidate=86400',
            'ETag': etag,
            'Vary': 'Accept',
            ...(disp ? { 'Content-Disposition': disp } : {}),
          },
        });
      }
    } catch {
      // cache miss — try next
    }
  }

  // ── Fetch full file from R2 ─────────────────────────────────────────────
  let obj;
  try {
    obj = await r2.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  } catch {
    return new Response('Not found', { status: 404 });
  }
  if (!obj.Body) return new Response('Not found', { status: 404 });

  const fileBuffer = Buffer.from(toArrayBuffer(await obj.Body.transformToByteArray()));

  // ── CR2/RAW: extract embedded JPEG → WebP 1200px preview ──────────────
  if (isRaw) {
    const extracted = extractRawThumbnail(fileBuffer);

    if (!extracted) {
      console.warn('[share/img-preview] No embedded JPEG in', key);
      return new Response(null, { status: 204 });
    }

    const { jpeg: embedded, orientation } = extracted;
    const webp = await toWebpPreview(embedded, orientation);
    const body = webp ?? embedded;
    const contentType = webp ? 'image/webp' : 'image/jpeg';

    try {
      void r2.send(new PutObjectCommand({
        Bucket: BUCKET,
        Key: previewKey,
        Body: body,
        ContentType: contentType,
      })).catch((e) => console.warn('[share/img-preview] cache write failed:', e));
    } catch (e) {
      console.warn('[share/img-preview] cache write could not be issued:', e);
    }

    const disp = disposition(key, contentType, download);
    return new Response(toArrayBuffer(body), {
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=604800, stale-while-revalidate=86400',
        'ETag': `"${key}-${body.length}"`,
        'Vary': 'Accept',
        ...(disp ? { 'Content-Disposition': disp } : {}),
      },
    });
  }

  // ── Regular images: sharp resize → WebP 1200px ─────────────────────────
  let previewBuffer: Buffer;
  try {
    const sharpModule = await import('sharp');
    const sharpFn = sharpModule.default ?? sharpModule;
    previewBuffer = await sharpFn(fileBuffer)
      .resize(1200, 1200, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 85 })
      .toBuffer();
  } catch (err) {
    console.error('[share/img-preview] sharp failed for', key, ':', err);
    return new Response(fileBuffer, {
      headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=604800' },
    });
  }

  try {
    void r2.send(new PutObjectCommand({
      Bucket: BUCKET,
      Key: previewKey,
      Body: previewBuffer,
      ContentType: 'image/webp',
    })).catch((e) => console.warn('[share/img-preview] cache write failed:', e));
  } catch (e) {
    console.warn('[share/img-preview] cache write could not be issued:', e);
  }

  const disp = disposition(key, 'image/webp', download);
  return new Response(toArrayBuffer(previewBuffer), {
    headers: {
      'Content-Type': 'image/webp',
      'Cache-Control': 'public, max-age=604800, stale-while-revalidate=86400',
      'ETag': `"${key}-${previewBuffer.length}"`,
      'Vary': 'Accept',
      ...(disp ? { 'Content-Disposition': disp } : {}),
    },
  });
}
