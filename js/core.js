export class AppError extends Error {
  constructor(code, message, cause) {
    super(message, { cause });
    this.name = 'AppError';
    this.code = code;
  }
}

export function requireValue(condition, code, message) {
  if (!condition) throw new AppError(code, message);
}

export function positiveId(value) {
  requireValue(Number.isSafeInteger(value) && value > 0, 'INVALID_INPUT', 'Kimlik pozitif tam sayı olmalı.');
  return value;
}

export function rows(db, sql, parameters = []) {
  const statement = db.prepare(sql);
  try {
    statement.bind(parameters);
    const result = [];
    while (statement.step()) result.push(statement.getAsObject());
    return result;
  } finally {
    statement.free();
  }
}

export function metadata(db) {
  return Object.fromEntries(rows(db, 'SELECT key,value FROM metadata').map(row => [row.key, row.value]));
}

export function putMetadata(db, values) {
  for (const [key, value] of Object.entries(values)) {
    db.run('INSERT INTO metadata(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [key, String(value)]);
  }
}

export function checkDatabase(db) {
  db.run('PRAGMA foreign_keys=ON');
  requireValue(rows(db, 'PRAGMA user_version')[0].user_version === 2, 'SCHEMA_VERSION', 'Desteklenmeyen SQLite şema sürümü; veri korunuyor.');
  requireValue(rows(db, 'PRAGMA integrity_check')[0].integrity_check === 'ok' && rows(db, 'PRAGMA foreign_key_check').length === 0,
    'SNAPSHOT_CORRUPT', 'SQLite bütünlük veya referans kontrolü başarısız.');
}

export async function sha256(bytes) {
  requireValue(globalThis.crypto?.subtle, 'CRYPTO_UNAVAILABLE', 'SHA-256 için HTTPS veya localhost gerekir.');
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
}

export async function fetchLocal(url, kind = 'bytes', timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
    requireValue(response.ok, 'ASSET_LOAD', `Yerel dosya yüklenemedi (${response.status}): ${url}`);
    return kind === 'json' ? await response.json() : kind === 'text' ? await response.text() : new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    if (controller.signal.aborted) throw new AppError('ASSET_TIMEOUT', 'Yerel dosya yüklemesi zaman aşımına uğradı; sunucu bağlantısını kontrol edip yeniden deneyin.', error);
    throw error instanceof AppError ? error : new AppError('ASSET_LOAD', 'Yerel dosya okunamadı; sunucuyu ve dosyaları kontrol edin.', error);
  } finally { clearTimeout(timer); }
}

export function contentSequence(version, datasetId) {
  const namespace = /^yds-(pilot|production)-v1$/.exec(datasetId)?.[1];
  const match = /^(pilot|production)-(\d{4,})$/.exec(version);
  requireValue(namespace && match && match[1] === namespace && Number.isSafeInteger(Number(match[2])) && Number(match[2]) > 0,
    'CONTENT_VERSION', 'Geçersiz içerik sürümü veya veri seti.');
  return Number(match[2]);
}
