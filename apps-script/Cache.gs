// Chunked CacheService helpers shared by every feature file.

// ---- Cache helpers (chunked) -------------------------------------------------
function readCache(key) {
  const cache = CacheService.getScriptCache();
  const chunkCount = Number(cache.get(key + ":n"));
  if (!chunkCount) return null;
  const keys = [];
  for (let index = 0; index < chunkCount; index++) keys.push(key + ":" + index);
  const chunks = cache.getAll(keys);
  let body = "";
  for (const chunkKey of keys) {
    if (chunks[chunkKey] === undefined) return null;   // a chunk expired: refetch
    body += chunks[chunkKey];
  }
  return body;
}

function writeCache(key, body, seconds) {
  const entries = {};
  let chunkCount = 0;
  for (let start = 0; start < body.length; start += CHUNK_SIZE) {
    entries[key + ":" + chunkCount++] = body.substring(start, start + CHUNK_SIZE);
  }
  entries[key + ":n"] = String(chunkCount);
  try { CacheService.getScriptCache().putAll(entries, seconds); } catch (error) { /* too big: skip caching */ }
}
