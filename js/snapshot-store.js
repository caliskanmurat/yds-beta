import { AppError, requireValue } from './core.js';

function storageError(error) {
  if (error instanceof AppError) return error;
  return new AppError(error?.name === 'QuotaExceededError' ? 'STORAGE_QUOTA' : 'STORAGE_WRITE',
    error?.name === 'QuotaExceededError'
      ? 'Depolama kotası doldu. Son sağlam kayıt korunuyor; yer açıp aynı işlemi yeniden deneyin.'
      : 'Kalıcı kayıt tamamlanmadı. Son sağlam kayıt korunuyor; yeniden deneyin.', error);
}

export class SnapshotStore {
  #name;
  #db;
  #clock;
  #leaseMs;
  #fault;
  #transactionTimeoutMs;
  constructor(db, { clock = Date.now, leaseMs = 20000, fault = null, transactionTimeoutMs = 15000, name = null } = {}) {
    this.#db = db;
    this.#name = name ?? (typeof db?.name === 'string' ? db.name : 'snapshots');
    this.#clock = clock;
    this.#leaseMs = leaseMs;
    this.#fault = fault;
    this.#transactionTimeoutMs = transactionTimeoutMs;
  }
  get name() { return this.#name ?? (typeof this.#db?.name === 'string' ? this.#db.name : 'snapshots'); }
  static open(name, options = {}) {
    requireValue(globalThis.indexedDB, 'STORAGE_UNAVAILABLE', 'Bu ortamda IndexedDB kullanılamıyor.');
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      let settled = false;
      const fail = error => { if (!settled) { settled = true; clearTimeout(timer); reject(error); } };
      const timer = setTimeout(() => fail(new AppError('STORAGE_TIMEOUT', 'Kişisel kayıt açılışı tamamlanmadı. Veri silinmedi; yeniden deneyin.')), options.openTimeoutMs ?? 15000);
      request.onupgradeneeded = () => {
        if (settled) { request.transaction.abort(); return; }
        request.result.createObjectStore('snapshots');
        request.result.createObjectStore('control');
      };
      request.onerror = () => fail(new AppError('STORAGE_OPEN', 'IndexedDB açılamadı; mevcut veriler sıfırlanmadı.', request.error));
      request.onblocked = () => fail(new AppError('STORAGE_BLOCKED', 'Depolama açılışını başka sekme engelliyor; eski sekmeleri kapatın.'));
      request.onsuccess = () => {
        const db = request.result;
        clearTimeout(timer);
        if (settled) { db.close(); return; }
        settled = true;
        db.onversionchange = () => db.close();
        resolve(new SnapshotStore(db, { ...options, name }));
      };
    });
  }
  #transaction(mode, action) {
    return new Promise((resolve, reject) => {
      let tx;
      let value;
      let failure;
      let timer;
      try {
        // strict desteklenmezse tarayıcının normal atomik transaction davranışı kullanılır.
        try { tx = this.#db.transaction(['snapshots', 'control'], mode, { durability: 'strict' }); }
        catch (error) {
          if (!(error instanceof TypeError)) throw error;
          tx = this.#db.transaction(['snapshots', 'control'], mode);
        }
        const abort = error => { failure = error; try { tx.abort(); } catch { /* Zaten sonlanmış olabilir. */ } };
        tx.oncomplete = () => { clearTimeout(timer); resolve(value); };
        tx.onabort = () => { clearTimeout(timer); reject(storageError(failure ?? tx.error)); };
        tx.onerror = () => { failure ??= tx.error; };
        timer = setTimeout(() => {
          // Sadece Promise'i bırakmak geç gelen bir yazıyı gizlerdi. Gerçek transaction iptal edilir;
          // sonuç yalnız abort/complete olayında açıklanır, revision ve son sağlam kopya korunur.
          failure = new AppError('STORAGE_TIMEOUT', 'Depolama işlemi zamanında tamamlanmadı. Son kayıt korunuyor; yeniden deneyin.');
          try { tx.abort(); } catch { /* Commit zaten tamamlandıysa oncomplete kesin sonucu verir. */ }
        }, this.#transactionTimeoutMs);
        action(tx, result => { value = result; }, abort);
      } catch (error) {
        clearTimeout(timer);
        if (tx) { try { tx.abort(); } catch { /* Sonlanmış işlem. */ } }
        reject(storageError(error));
      }
    });
  }
  read() {
    return this.#transaction('readonly', (tx, done) => {
      const snapshots = tx.objectStore('snapshots');
      const current = snapshots.get('current');
      const previous = snapshots.get('previous');
      previous.onsuccess = () => done({ current: current.result, previous: previous.result });
    });
  }
  acquire(owner) {
    return this.#transaction('readwrite', (tx, done, abort) => {
      const store = tx.objectStore('control');
      const request = store.get('lease');
      request.onsuccess = () => {
        try {
          const prior = request.result;
          const now = this.#clock();
          if (prior?.owner && prior.owner !== owner && prior.expiresAt > now) { done(null); return; }
          const lease = { owner, token: (prior?.token ?? 0) + 1, expiresAt: now + this.#leaseMs };
          store.put(lease, 'lease');
          done(lease);
        } catch (error) { abort(error); }
      };
    });
  }
  #checkLease(current, lease) {
    requireValue(lease && current?.owner === lease.owner && current.token === lease.token && current.expiresAt > this.#clock(),
      'WRITER_LOST', 'Yazıcı yetkisi yok veya süresi doldu. Veriyi yenileyip yazıcı yetkisini yeniden alın.');
  }
  renew(lease) {
    return this.#transaction('readwrite', (tx, done, abort) => {
      const store = tx.objectStore('control');
      const request = store.get('lease');
      request.onsuccess = () => {
        try {
          this.#checkLease(request.result, lease);
          const renewed = { ...request.result, expiresAt: this.#clock() + this.#leaseMs };
          store.put(renewed, 'lease');
          done(renewed);
        } catch (error) { abort(error); }
      };
    });
  }
  release(lease) {
    return this.#transaction('readwrite', (tx, done) => {
      const store = tx.objectStore('control');
      const request = store.get('lease');
      request.onsuccess = () => {
        const current = request.result;
        if (current?.owner === lease?.owner && current?.token === lease?.token) {
          store.put({ ...current, owner: null, expiresAt: 0 }, 'lease');
        }
        done();
      };
    });
  }
  save(snapshot, expectedRevision, lease, recoveryKey = null) {
    requireValue(Number.isSafeInteger(expectedRevision) && expectedRevision >= 0 && Number.isSafeInteger(snapshot.revision) && snapshot.revision === expectedRevision + 1,
      'REVISION_CONFLICT', 'Geçersiz kayıt sıra numarası.');
    return this.#transaction('readwrite', (tx, done, abort) => {
      const snapshots = tx.objectStore('snapshots');
      const control = tx.objectStore('control');
      const currentRequest = snapshots.get('current');
      const leaseRequest = control.get('lease');
      let ready = 0;
      const write = () => {
        if (++ready !== 2) return;
        try {
          const current = currentRequest.result;
          this.#checkLease(leaseRequest.result, lease);
          requireValue((current?.revision ?? 0) === expectedRevision, 'REVISION_CONFLICT', 'Başka sekme daha yeni kayıt yaptı; eski snapshot yazılamaz.');
          requireValue(!current || current.datasetId === snapshot.datasetId, 'DATASET_MISMATCH', 'Kişisel veri başka veri setine yazılamaz.');
          if (current) {
            snapshots.put(current, 'previous');
            if (recoveryKey) snapshots.put(current, recoveryKey);
          }
          control.put({ ...leaseRequest.result, expiresAt: this.#clock() + this.#leaseMs }, 'lease');
          const saved = snapshots.put(snapshot, 'current');
          saved.onsuccess = () => {
            try { this.#fault?.('after-put', tx); } catch (error) { abort(error); }
          };
          done(snapshot.revision);
        } catch (error) { abort(error); }
      };
      currentRequest.onsuccess = write;
      leaseRequest.onsuccess = write;
    });
  }
  close() { this.#db.close(); }
}
