import type { BuilderProject, ChatMessage } from "./types";

export const LOCAL_PROJECTS_KEY_PREFIX = "openmi_builder_local_projects_v2_";
export const LOCAL_MESSAGES_KEY_PREFIX = "openmi_builder_msgs_v2_";
export const LEGACY_LOCAL_PROJECTS_KEY = "openmi_builder_local_projects_v1";
export const LEGACY_LOCAL_MESSAGES_PREFIX = "openmi_builder_msgs_v1_";

function getSafeStorage(storage?: Storage): Storage | null {
  if (storage) return storage;
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function readLocalProjects(userId: string, storage?: Storage): BuilderProject[] {
  const s = getSafeStorage(storage);
  if (!s || !userId) return [];

  const merged = new Map<string, BuilderProject>();

  const collectFromKey = (key: string, overwrite: boolean) => {
    try {
      const raw = s.getItem(key);
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (
          item &&
          typeof item === "object" &&
          typeof (item as BuilderProject).id === "string" &&
          (item as BuilderProject).user_id === userId
        ) {
          const proj = item as BuilderProject;
          if (overwrite || !merged.has(proj.id)) {
            merged.set(proj.id, proj);
          }
        }
      }
    } catch {
      // ignore malformed cache entries
    }
  };

  // Load legacy v1 entries belonging to this user first, then v2 scoped entries override
  collectFromKey(LEGACY_LOCAL_PROJECTS_KEY, true);
  collectFromKey(`${LOCAL_PROJECTS_KEY_PREFIX}${userId}`, true);

  return Array.from(merged.values());
}

export function writeLocalProjects(
  userId: string,
  projects: BuilderProject[],
  storage?: Storage,
): void {
  const s = getSafeStorage(storage);
  if (!s || !userId) return;
  try {
    const scoped = projects.filter(
      (p) => Boolean(p && typeof p === "object" && p.user_id === userId),
    );
    s.setItem(`${LOCAL_PROJECTS_KEY_PREFIX}${userId}`, JSON.stringify(scoped));
  } catch {
    // ignore storage quota errors
  }
}

export function readLocalMessages(
  userId: string,
  projectId: string,
  storage?: Storage,
): ChatMessage[] {
  const s = getSafeStorage(storage);
  if (!s || !userId || !projectId) return [];

  const scopedKey = `${LOCAL_MESSAGES_KEY_PREFIX}${userId}_${projectId}`;
  const legacyKey = `${LEGACY_LOCAL_MESSAGES_PREFIX}${projectId}`;

  for (const key of [scopedKey, legacyKey]) {
    try {
      const raw = s.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        return parsed as ChatMessage[];
      }
    } catch {
      // ignore malformed cache entries
    }
  }
  return [];
}

export function writeLocalMessages(
  userId: string,
  projectId: string,
  messages: ChatMessage[],
  storage?: Storage,
): void {
  const s = getSafeStorage(storage);
  if (!s || !userId || !projectId) return;
  try {
    s.setItem(`${LOCAL_MESSAGES_KEY_PREFIX}${userId}_${projectId}`, JSON.stringify(messages));
  } catch {
    // ignore storage quota errors
  }
}

export function clearBuilderLocalCache(storage?: Storage): void {
  const s = getSafeStorage(storage);
  if (!s) return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < s.length; i += 1) {
      const key = s.key(i);
      if (!key) continue;
      if (
        key === LEGACY_LOCAL_PROJECTS_KEY ||
        key.startsWith(LEGACY_LOCAL_MESSAGES_PREFIX) ||
        key.startsWith(LOCAL_PROJECTS_KEY_PREFIX) ||
        key.startsWith(LOCAL_MESSAGES_KEY_PREFIX)
      ) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      s.removeItem(key);
    }
  } catch {
    // ignore storage access errors
  }
}
