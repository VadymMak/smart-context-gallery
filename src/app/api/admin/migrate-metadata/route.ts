import { NextResponse } from 'next/server';
import { GetObjectCommand, PutObjectCommand, CopyObjectCommand } from '@aws-sdk/client-s3';
import { requireAdmin } from '@/lib/auth';
import { r2, BUCKET } from '@/lib/r2';
import { loadMetadata, saveMetadata, type MetadataStore, type ImageMetadata } from '@/lib/metadata';

export async function POST() {
  const adminError = await requireAdmin();
  if (adminError) return adminError;

  try {
    // 1. Read the legacy global _metadata.json
    let legacy: MetadataStore | null = null;
    try {
      const response = await r2.send(new GetObjectCommand({ Bucket: BUCKET, Key: '_metadata.json' }));
      const body = await response.Body?.transformToString();
      if (body) legacy = JSON.parse(body) as MetadataStore;
    } catch (error: unknown) {
      const err = error as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (err.name !== 'NoSuchKey' && err.$metadata?.httpStatusCode !== 404) throw error;
    }

    if (!legacy || Object.keys(legacy.images).length === 0) {
      return NextResponse.json({ message: 'No _metadata.json found or it is empty — nothing to migrate' });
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

    // 3. Merge into per-user files (idempotent: existing entries are kept,
    //    legacy entries are added only when the key is absent)
    const mergedCounts: Record<string, { existing: number; added: number }> = {};

    for (const [userId, legacyImages] of byUser) {
      const existing = await loadMetadata(userId);
      let added = 0;
      for (const [key, meta] of Object.entries(legacyImages)) {
        if (!existing.images[key]) {
          existing.images[key] = meta;
          added++;
        }
      }
      // Merge projects
      const allProjects = new Set([
        ...existing.projects,
        ...Object.values(existing.images)
          .map((m) => m.project)
          .filter((p): p is string => !!p),
      ]);
      existing.projects = [...allProjects];

      await saveMetadata(userId, existing);
      mergedCounts[userId] = {
        existing: Object.keys(existing.images).length - added,
        added,
      };
    }

    // 4. Merge orphans (idempotent)
    let orphanCount = 0;
    let orphansAdded = 0;
    if (Object.keys(orphans).length > 0) {
      orphanCount = Object.keys(orphans).length;
      let existingOrphans: MetadataStore = { version: 1, images: {}, projects: [] };
      try {
        const response = await r2.send(new GetObjectCommand({ Bucket: BUCKET, Key: '_metadata/_orphans.json' }));
        const body = await response.Body?.transformToString();
        if (body) existingOrphans = JSON.parse(body) as MetadataStore;
      } catch { /* no existing orphans file */ }

      for (const [key, meta] of Object.entries(orphans)) {
        if (!existingOrphans.images[key]) {
          existingOrphans.images[key] = meta;
          orphansAdded++;
        }
      }

      await r2.send(new PutObjectCommand({
        Bucket: BUCKET,
        Key: '_metadata/_orphans.json',
        Body: JSON.stringify(existingOrphans, null, 2),
        ContentType: 'application/json',
      }));
    }

    // 5. Keep legacy file as backup (idempotent — overwrites previous backup)
    await r2.send(new CopyObjectCommand({
      Bucket: BUCKET,
      CopySource: `${BUCKET}/_metadata.json`,
      Key: '_metadata.legacy.json',
    }));

    return NextResponse.json({
      migrated: true,
      totalEntries,
      users: [...byUser.keys()],
      perUser: mergedCounts,
      orphanCount,
      orphansAdded,
      legacyBackup: '_metadata.legacy.json',
    });
  } catch (error) {
    console.error('[migrate-metadata] Error:', error);
    return NextResponse.json({ error: 'Migration failed' }, { status: 500 });
  }
}
