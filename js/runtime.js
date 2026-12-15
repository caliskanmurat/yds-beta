import { AppError, fetchLocal, requireValue, sha256 } from './core.js';

const vendorBase = new URL('../vendor/sql.js/', import.meta.url);
let runtimePromise;

function loadScript(url, integrity, timeoutMs) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url;
    script.integrity = integrity;
    script.crossOrigin = 'anonymous';
    const timer = setTimeout(() => { script.remove(); reject(new AppError('SQLJS_LOAD', 'sql.js yüklemesi zaman aşımına uğradı.')); }, timeoutMs);
    script.onload = () => { clearTimeout(timer); resolve(); };
    script.onerror = () => { clearTimeout(timer); script.remove(); reject(new AppError('SQLJS_LOAD', 'Yerel sql.js dosyası yüklenemedi veya özeti uyuşmadı.')); };
    document.head.append(script);
  });
}

export async function initializeRuntime({ base = vendorBase, timeoutMs = 15000 } = {}) {
  try {
    const manifest = await fetchLocal(new URL('manifest.json', base), 'json');
    requireValue(manifest.version === '1.15.2', 'SQLJS_VERSION', 'Beklenmeyen sql.js sürümü.');
    const wasm = await fetchLocal(new URL('sql-wasm.wasm', base));
    requireValue(await sha256(wasm) === manifest.files['sql-wasm.wasm'].sha256, 'WASM_HASH', 'WASM dosyası bozuk; yerel paketi doğrulayın.');
    const hash = manifest.files['sql-wasm.js'].sha256.match(/../g).map(hex => String.fromCharCode(parseInt(hex, 16))).join('');
    await loadScript(new URL('sql-wasm.js', base), `sha256-${btoa(hash)}`, timeoutMs);
    requireValue(typeof globalThis.initSqlJs === 'function', 'SQLJS_LOAD', 'sql.js başlatıcısı bulunamadı.');
    return await globalThis.initSqlJs({ wasmBinary: wasm, locateFile: name => new URL(name, base).href });
  } catch (error) {
    throw error instanceof AppError ? error : new AppError('WASM_LOAD', 'WASM başlatılamadı; tarayıcı desteğini ve yerel dosyaları kontrol edin.', error);
  }
}

export function loadRuntime() {
  runtimePromise ??= initializeRuntime().catch(error => { runtimePromise = undefined; throw error; });
  return runtimePromise;
}
