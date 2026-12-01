import { GetObjectCommand, PutObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { r2, BUCKET } from './r2';

export interface ImageMetadata {
  key: string;
  filename: string;
  folder: string;
  size: number;
  uploadedAt: string;
  description: string;
  tags: string[];
  category: string;
  style: string;
  colors: string[];
  project?: string;
  fileType?: string;
}

export interface MetadataStore {
  version: number;
  images: Record<string, ImageMetadata>;
  projects: string[];
}

function metadataKey(userId: string): string {
  return `_metadata/${userId}.json`;
}

function createEmptyStore(): MetadataStore {
  return { version: 1, images: {}, projects: [] };
}

async function loadFromR2(key: string): Promise<MetadataStore | null> {
  try {
    const response = await r2.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
    const body = await response.Body?.transformToString();
    if (!body) return null;
    return JSON.parse(body) as MetadataStore;
  } catch (error: unknown) {
    const err = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (err.name === 'NoSuchKey' || err.$metadata?.httpStatusCode === 404) {
      return null;
    }
    throw error;
  }
}

async function saveToR2(key: string, store: MetadataStore): Promise<void> {
  await r2.send(new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
    Body: JSON.stringify(store, null, 2),
    ContentType: 'application/json',
  }));
}

function userIdFromKey(imageKey: string): string {
  const slash = imageKey.indexOf('/');
  return slash > 0 ? imageKey.slice(0, slash) : imageKey;
}

// ── Legacy fallback ───────────────────────────────────────────────────────────
// Before /api/admin/migrate-metadata has run, _metadata/{userId}.json does not
// exist. Fall back to the global _metadata.json and filter by userId prefix.
// Remove this branch once the migration has been verified in production.

async function loadLegacySlice(userId: string): Promise<MetadataStore> {
  const legacy = await loadFromR2('_metadata.json');
  if (!legacy) return createEmptyStore();

  const prefix = `${userId}/`;
  const images = Object.fromEntries(
    Object.entries(legacy.images).filter(([key]) => key.startsWith(prefix)),
  );
  const projects = [...new Set(
    Object.values(images)
      .map((m) => m.project)
      .filter((p): p is string => !!p),
  )];
  return { version: 1, images, projects };
}

// ── Per-user API ──────────────────────────────────────────────────────────────

export async function loadMetadata(userId: string): Promise<MetadataStore> {
  const perUser = await loadFromR2(metadataKey(userId));
  if (perUser) return perUser;
  return loadLegacySlice(userId);
}

export async function saveMetadata(userId: string, store: MetadataStore): Promise<void> {
  return saveToR2(metadataKey(userId), store);
}

const MAX_RETRIES = 5;
const jitter = () => new Promise<void>((r) => setTimeout(r, 40 + Math.random() * 80));

// On the first write for a user whose per-user file does not exist,
// migrate that user inline: load the legacy slice, merge, then write.
async function ensurePerUserFile(userId: string): Promise<MetadataStore> {
  const perUser = await loadFromR2(metadataKey(userId));
  if (perUser) return perUser;

  // Per-user file missing — seed from legacy
  const legacy = await loadLegacySlice(userId);
  if (Object.keys(legacy.images).length > 0) {
    await saveMetadata(userId, legacy);
    console.log(`[metadata] Inline-migrated ${Object.keys(legacy.images).length} entries for ${userId}`);
  }
  return legacy;
}

export async function addImageMetadata(meta: ImageMetadata): Promise<void> {
  const userId = userIdFromKey(meta.key);
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const store = await ensurePerUserFile(userId);
    store.images[meta.key] = meta;
    await saveMetadata(userId, store);

    if (attempt < MAX_RETRIES - 1) {
      await jitter();
      const verify = await loadMetadata(userId);
      if (verify.images[meta.key]) return;
      console.warn(`[metadata] Write conflict (attempt ${attempt + 1}/${MAX_RETRIES}), retrying…`);
    }
  }
}

export async function removeImageMetadata(key: string): Promise<void> {
  const userId = userIdFromKey(key);
  const store = await ensurePerUserFile(userId);
  delete store.images[key];
  await saveMetadata(userId, store);
}

export async function searchImages(query: string, userId: string): Promise<ImageMetadata[]> {
  const store = await loadMetadata(userId);
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);

  return Object.values(store.images).filter((img) => {
    const searchable = [
      img.description,
      ...img.tags,
      img.category,
      img.style,
      ...img.colors,
      img.folder,
      img.project || '',
      img.filename,
      img.fileType || '',
    ].join(' ').toLowerCase();

    return terms.every((term) => searchable.includes(term));
  });
}

export async function getProjectImages(project: string, userId: string): Promise<ImageMetadata[]> {
  const store = await loadMetadata(userId);
  return Object.values(store.images).filter((img) => img.project === project);
}

export async function assignProject(keys: string[], project: string, userId: string): Promise<void> {
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const store = await ensurePerUserFile(userId);
    for (const key of keys) {
      if (store.images[key]) store.images[key].project = project;
    }
    if (!store.projects.includes(project)) store.projects.push(project);
    await saveMetadata(userId, store);

    if (attempt < MAX_RETRIES - 1) {
      await jitter();
      const verify = await loadMetadata(userId);
      const allSet = keys.every(
        (k) => !verify.images[k] || verify.images[k].project === project
      );
      if (allSet) return;
      console.warn(`[metadata] assignProject conflict (attempt ${attempt + 1}/${MAX_RETRIES}), retrying…`);
    }
  }
}

// ── Admin helpers (read all users) ────────────────────────────────────────────

export async function loadAllMetadata(): Promise<MetadataStore> {
  const merged = createEmptyStore();
  const allProjects = new Set<string>();

  let continuationToken: string | undefined;
  const userFiles: string[] = [];

  do {
    const response = await r2.send(new ListObjectsV2Command({
      Bucket: BUCKET,
      Prefix: '_metadata/',
      ContinuationToken: continuationToken,
    }));
    for (const obj of response.Contents || []) {
      if (obj.Key && obj.Key.endsWith('.json') && obj.Key !== '_metadata/_orphans.json') {
        userFiles.push(obj.Key);
      }
    }
    continuationToken = response.NextContinuationToken;
  } while (continuationToken);

  if (userFiles.length > 0) {
    const stores = await Promise.all(userFiles.map((k) => loadFromR2(k)));
    for (const store of stores) {
      if (!store) continue;
      Object.assign(merged.images, store.images);
      for (const p of store.projects) allProjects.add(p);
    }

    // Also include orphans if they exist
    const orphans = await loadFromR2('_metadata/_orphans.json');
    if (orphans) Object.assign(merged.images, orphans.images);
  } else {
    // No per-user files yet — fall back to legacy global file
    const legacy = await loadFromR2('_metadata.json');
    if (legacy) {
      Object.assign(merged.images, legacy.images);
      for (const p of legacy.projects) allProjects.add(p);
    }
  }

  merged.projects = [...allProjects];
  return merged;
}
