import { NextResponse } from 'next/server';
import { GetObjectCommand, PutObjectCommand, CopyObjectCommand } from '@aws-sdk/client-s3';
import { requireAdmin } from '@/lib/auth';
import { r2, BUCKET } from '@/lib/r2';
import { saveMetadata, type MetadataStore, type ImageMetadata } from '@/lib/metadata';

export async function POST() {
  const adminError = await requireAdmin();
  if (adminError) return adminError;

  try {
    // 1. Read the legacy global _metadata.json
    let legacy: MetadataStore;
    try {
      const response = await r2.send(new GetObjectCommand({ Bucket: BUCKET, Key: '_metadata.json' }));
      const body = await response.Body?.transformToString();
      if (!body) {
        return NextResponse.json({ message: 'No _metadata.json found — nothing to migrate' });
      }
      legacy = JSON.parse(body) as MetadataStore;
    } catch (error: unknown) {
      const err = error as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (err.name === 'NoSuchKey' || err.$metadata?.httpStatusCode === 404) {
        return NextResponse.json({ message: 'No _metadata.json found — nothing to migrate' });
      }
      throw error;
    }

    // 2. Split by user prefix
    const byUser = new Map<string, Record<string, ImageMetadata>>();
    const orphans: Record<string, ImageMetadata> = {};
    let totalEntries = 0;

    for (const [key, meta] of Object.entries(legacy.images)) {
      totalEntries++;
      const slash = key.indexOf('/');
      const prefix = slash > 0 ? key.slice(0, slash) : '';

      if (prefix.startsWith('user_')) {
        if (!byUser.has(prefix)) byUser.set(prefix, {});
        byUser.get(prefix)![key] = meta;
      } else {
        orphans[key] = meta;
      }
    }

    // 3. Save per-user files
    for (const [userId, images] of byUser) {
      const store: MetadataStore = {
        version: 1,
        images,
        projects: [...new Set(
          Object.values(images)
            .map((m) => m.project)
            .filter((p): p is string => !!p)
        )],
      };
      await saveMetadata(userId, store);
    }

    // 4. Save orphans if any
    let orphanCount = 0;
    if (Object.keys(orphans).length > 0) {
      orphanCount = Object.keys(orphans).length;
      const orphanStore: MetadataStore = {
        version: 1,
        images: orphans,
        projects: [],
      };
      await r2.send(new PutObjectCommand({
        Bucket: BUCKET,
        Key: '_metadata/_orphans.json',
        Body: JSON.stringify(orphanStore, null, 2),
        ContentType: 'application/json',
      }));
    }

    // 5. Rename legacy file (keep as backup)
    await r2.send(new CopyObjectCommand({
      Bucket: BUCKET,
      CopySource: `${BUCKET}/_metadata.json`,
      Key: '_metadata.legacy.json',
    }));

    return NextResponse.json({
      migrated: true,
      totalEntries,
      users: [...byUser.keys()],
      entriesPerUser: Object.fromEntries(
        [...byUser.entries()].map(([uid, imgs]) => [uid, Object.keys(imgs).length])
      ),
      orphanCount,
      legacyBackup: '_metadata.legacy.json',
    });
  } catch (error) {
    console.error('[migrate-metadata] Error:', error);
    return NextResponse.json({ error: 'Migration failed' }, { status: 500 });
  }
}
