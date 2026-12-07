const { invalidateCloudTempUrl } = require('./cloudTempUrlCache');

function timestamp(value) {
  if (!value) return 0;
  if (typeof value.toDate === 'function') return value.toDate().getTime() || 0;
  if (typeof value.seconds === 'number') return value.seconds * 1000 + Math.floor((value.nanoseconds || 0) / 1e6);
  return new Date(value.$date || value).getTime() || 0;
}

function catalogStamp(rows = [], marker = '') {
  return JSON.stringify([marker, ...rows.map(row => [
    row._id || '', row.version || 0, row.mediaRevision || 0,
    timestamp(row.updatedAt)
  ])]);
}

async function readCatalogStamp(query) {
  const [latest, count] = await Promise.all([
    query.orderBy('updatedAt', 'desc').field({ _id: true, updatedAt: true, version: true }).limit(1).get(),
    query.count()
  ]);
  return catalogStamp(latest.data || [], count.total);
}

function removedMediaReferences(previous = [], next = []) {
  const references = rows => new Set(rows.flatMap(row => [
    row.image, row.coverImageFileId, ...(Array.isArray(row.images) ? row.images : [])
  ]).filter(id => typeof id === 'string' && id.startsWith('cloud://')));
  const kept = references(next);
  return [...references(previous)].filter(id => !kept.has(id));
}

function invalidateRemovedMedia(previous, next, invalidateFile) {
  removedMediaReferences(previous, next).forEach(id => {
    invalidateCloudTempUrl(id);
    if (invalidateFile) invalidateFile(id);
  });
}

module.exports = { catalogStamp, readCatalogStamp, removedMediaReferences, invalidateRemovedMedia };
