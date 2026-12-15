import { AppError, requireValue } from './core.js';
import { WordsStore } from './words-store.js';

export function workerMessage(worker, data) {
  return new Promise((resolve, reject) => {
    if (!worker) { reject(new AppError('OFFLINE_UNAVAILABLE', 'Çevrimdışı paket henüz kurulmadı.')); return; }
    const channel = new MessageChannel();
    const timer = setTimeout(() => { channel.port1.close(); reject(new AppError('OFFLINE_TIMEOUT', 'Dosya denetimi zaman aşımına uğradı.')); }, 30000);
    channel.port1.onmessage = event => {
      clearTimeout(timer); channel.port1.close();
      event.data.ready ? resolve(event.data) : reject(new AppError('OFFLINE_INCOMPLETE', event.data.error ?? 'Çevrimdışı paket eksik.'));
    };
    worker.postMessage(data, [channel.port2]);
  });
}
export class PwaManager {
  #inspection = null;
  #checking = null;
  constructor(onState) { this.onState = onState; this.registration = null; this.ready = false; this.applying = false; }
  async start() {
    if (!isSecureContext || !('serviceWorker' in navigator)) { this.onState('Çevrimdışı hazır değil · HTTPS/localhost gerekli'); return; }
    try {
      this.registration = await navigator.serviceWorker.register(new URL('../sw.js', import.meta.url), { type: 'module', scope: new URL('../', import.meta.url).pathname, updateViaCache: 'none' });
      this.registration.addEventListener('updatefound', () => {
        const worker = this.registration.installing;
        worker?.addEventListener('statechange', () => {
          if (worker.state === 'installed' || worker.state === 'activated') this.inspect().catch(() => {});
          if (worker.state === 'redundant') this.onState(this.ready ? 'Önceki sürüm hazır · yeni paket kurulamadı' : 'Çevrimdışı hazır değil · indirme başarısız');
        });
      });
      navigator.serviceWorker.addEventListener('controllerchange', () => { if (this.applying) location.reload(); });
      document.addEventListener('visibilitychange', () => { if (!document.hidden) this.inspect().catch(() => {}); });
      let timer;
      try { await Promise.race([navigator.serviceWorker.ready, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Kurulum tamamlanmadı.')), 30000); })]); }
      finally { clearTimeout(timer); }
      await this.inspect();
    } catch (error) { this.ready = false; this.lastError = error.message; this.onState('Çevrimdışı hazır değil · Ayarlardan yeniden dene'); }
  }
  inspect() {
    this.#inspection ??= this.#inspect().finally(() => { this.#inspection = null; });
    return this.#inspection;
  }
  async #inspect() {
    try {
      const worker = navigator.serviceWorker.controller ?? this.registration?.active;
      const result = await workerMessage(worker, { type: 'INSPECT' });
      this.ready = true;
      this.onState(this.registration?.waiting ? 'Çevrimdışı hazır · yeni sürüm bekliyor' : !navigator.serviceWorker.controller ? 'Dosyalar doğrulandı · çevrimdışı kullanım için sayfayı yenile' : 'Çevrimdışı hazır · dosyalar doğrulandı');
      return result;
    } catch (error) { this.ready = false; this.onState('Çevrimdışı hazır değil · dosyalar eksik veya bozuk'); throw error; }
  }
  check() {
    this.#checking ??= this.#check().finally(() => { this.#checking = null; });
    return this.#checking;
  }
  async #check() {
    if (!this.registration) { await this.start(); return; }
    try { await this.inspect(); }
    catch { await workerMessage(this.registration.active, { type: 'REPAIR' }); await this.inspect(); }
    let timer;
    try {
      await Promise.race([this.registration.update(), new Promise(resolve => { timer = setTimeout(resolve, 10000); })]);
    } catch { /* Ağ yokken sağlam sürüm kullanılabilir. */ }
    finally { clearTimeout(timer); }
    // Kurulum bitince statechange yeni denetimi yapar; aynı eski paketi ikinci kez tarama.
  }
  async apply(SQL, progress) {
    const waiting = this.registration?.waiting;
    requireValue(waiting, 'NO_UPDATE', 'Uygulanacak hazır güncelleme bulunamadı. Önce dosyaları denetleyin.');
    requireValue(!progress.activeSession(), 'SESSION_ACTIVE', 'Önce açık çalışmayı bitirin.');
    const staged = await workerMessage(waiting, { type: 'INSPECT' });
    const cache = await caches.open(staged.cache);
    const base = new URL('../', import.meta.url);
    const manifest = await (await cache.match(new URL('data/content-manifest.json', base))).json();
    const bytes = new Uint8Array(await (await cache.match(new URL(`data/${manifest.database}`, base))).arrayBuffer());
    const next = new WordsStore(SQL, bytes, manifest);
    try { requireValue(!progress.checkUpdate(next).issues.length, 'CONTENT_ID', 'Güncellemede kişisel geçmişle uyuşmayan kimlikler var; mevcut sürüm korunuyor.'); }
    finally { next.close(); }
    // Uygulama yazım kuyruğunun tamamlanmasını ve yeni sekmede son snapshot'ın okunmasını sağlar.
    await progress.exportBackup();
    this.applying = true;
    try { await workerMessage(waiting, { type: 'ACTIVATE', buildId: staged.release.build_id }); }
    catch (error) { this.applying = false; throw error; }
  }
}
