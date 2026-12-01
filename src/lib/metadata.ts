import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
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

async function loadFromR2(key: string): Promise<MetadataStore> {
  try {
    const response = await r2.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
    const body = await response.Body?.transformToString();
    if (!body) return createEmptyStore();
    return JSON.parse(body) as MetadataStore;
  } catch (error: unknown) {
    const err = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (err.name === 'NoSuchKey' || err.$metadata?.httpStatusCode === 404) {
      return createEmptyStore();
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

// ── Per-user API ──────────────────────────────────────────────────────────────

export async function loadMetadata(userId: string): Promise<MetadataStore> {
  return loadFromR2(metadataKey(userId));
}

export async function saveMetadata(userId: string, store: MetadataStore): Promise<void> {
  return saveToR2(metadataKey(userId), store);
}

const MAX_RETRIES = 5;
const jitter = () => new Promise<void>((r) => setTimeout(r, 40 + Math.random() * 80));

export async function addImageMetadata(meta: ImageMetadata): Promise<void> {
  const userId = userIdFromKey(meta.key);
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const store = await loadMetadata(userId);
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
  const store = await loadMetadata(userId);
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
    const store = await loadMetadata(userId);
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

import { ListObjectsV2Command } from '@aws-sdk/client-s3';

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

  const stores = await Promise.all(userFiles.map((k) => loadFromR2(k)));
  for (const store of stores) {
    Object.assign(merged.images, store.images);
    for (const p of store.projects) allProjects.add(p);
  }
  merged.projects = [...allProjects];

  // Also include orphans if they exist
  try {
    const orphans = await loadFromR2('_metadata/_orphans.json');
    Object.assign(merged.images, orphans.images);
  } catch { /* no orphans file */ }

  return merged;
}
