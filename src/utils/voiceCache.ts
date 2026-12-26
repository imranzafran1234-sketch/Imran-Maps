const DB_NAME = 'imran_maps_voice_cache_v1';
const STORE_NAME = 'clips';
const DB_VERSION = 1;

export interface CachedVoiceRecord {
  key: string;
  blob: Blob;
  voiceId: string;
  voiceName: string;
  savedAt: number;
}

function openVoiceDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, {keyPath: 'key'});
          store.createIndex('voiceId', 'voiceId', {unique: false});
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function getCachedVoiceClip(key: string): Promise<CachedVoiceRecord | null> {
  const db = await openVoiceDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as CachedVoiceRecord) || null);
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function saveVoiceClip(
  key: string,
  blob: Blob,
  voiceId: string,
  voiceName: string,
): Promise<void> {
  const db = await openVoiceDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const record: CachedVoiceRecord = {
        key,
        blob,
        voiceId,
        voiceName,
        savedAt: Date.now(),
      };
      store.put(record);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function countVoiceClips(voiceId?: string): Promise<number> {
  const db = await openVoiceDb();
  if (!db) return 0;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = voiceId
        ? store.index('voiceId').count(IDBKeyRange.only(voiceId))
        : store.count();
      req.onsuccess = () => resolve(typeof req.result === 'number' ? req.result : 0);
      req.onerror = () => resolve(0);
      tx.oncomplete = () => db.close();
    } catch {
      db.close();
      resolve(0);
    }
  });
}

export async function getSavedCountsByVoice(): Promise<Record<string, number>> {
  const db = await openVoiceDb();
  if (!db) return {};
  return new Promise((resolve) => {
    const counts: Record<string, number> = {};
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          const rec = cursor.value as CachedVoiceRecord;
          if (rec?.voiceId) {
            counts[rec.voiceId] = (counts[rec.voiceId] || 0) + 1;
          }
          cursor.continue();
        }
      };
      tx.oncomplete = () => {
        db.close();
        resolve(counts);
      };
      tx.onerror = () => {
        db.close();
        resolve(counts);
      };
    } catch {
      db.close();
      resolve(counts);
    }
  });
}

/**
 * Finds any saved clip for the exact same `voiceId` + `language` + `text`,
 * regardless of which tone it was saved under, so changing tone never breaks saved playback.
 */
export async function findSavedVoiceClipForText(
  voiceId: string,
  language: string,
  text: string,
): Promise<CachedVoiceRecord | null> {
  const db = await openVoiceDb();
  if (!db) return null;
  const prefix = `${voiceId}|${language}|`;
  const suffix = `|${text}`;
  return new Promise((resolve) => {
    let found: CachedVoiceRecord | null = null;
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const index = tx.objectStore(STORE_NAME).index('voiceId');
      const req = index.openCursor(IDBKeyRange.only(voiceId));
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor && !found) {
          const rec = cursor.value as CachedVoiceRecord;
          if (rec?.key && rec.key.startsWith(prefix) && rec.key.endsWith(suffix)) {
            found = rec;
            return;
          }
          cursor.continue();
        }
      };
      tx.oncomplete = () => {
        db.close();
        resolve(found);
      };
      tx.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

/**
 * Returns the most recently saved clip for a given `voiceId` + `language`,
 * used for previewing a saved voice offline when live TTS quota is temporarily reached.
 */
export async function getAnySavedClipForVoice(
  voiceId: string,
  language: string,
): Promise<CachedVoiceRecord | null> {
  const db = await openVoiceDb();
  if (!db) return null;
  const prefix = `${voiceId}|${language}|`;
  return new Promise((resolve) => {
    let best: CachedVoiceRecord | null = null;
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const index = tx.objectStore(STORE_NAME).index('voiceId');
      const req = index.openCursor(IDBKeyRange.only(voiceId));
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          const rec = cursor.value as CachedVoiceRecord;
          if (rec?.key && rec.key.startsWith(prefix) && (!best || rec.savedAt > best.savedAt)) {
            best = rec;
          }
          cursor.continue();
        }
      };
      tx.oncomplete = () => {
        db.close();
        resolve(best);
      };
      tx.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function clearVoiceClips(): Promise<void> {
  const db = await openVoiceDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}
