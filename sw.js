/* Yerel hazırlayıcı RELEASE değerini ekler; üretilen sw.js Git dışında kalır. */
import initSqlJs from './worker-sql.js';
import { WordsStore } from './js/words-store.js';
import { checkDatabase, contentSequence, metadata, rows } from './js/core.js';
import { checkContentCompatibility } from './js/content-compatibility.js';
const RELEASE = {"app_version": "4.0.0", "schema_version": 2, "content_version": "production-0042", "dataset_id": "yds-production-v1", "data_class": "production_candidate", "score_version": "unknown", "min_compatible_app": "4.0.0", "db_sha256": "f60a6ac94939a680155214d1997ba79153de3d5c478743ad2dcb6a0804276bf8", "files": [{"path": "index.html", "sha256": "25ddf0cdb6ef375ebdd5006e9842a52d56abc728eda9cedd287317c1273d10b1", "bytes": 2400}, {"path": "styles.css", "sha256": "b88807920a50dc5d1328c1bd2a12b8b69e571757982fc070bbdba208d67225aa", "bytes": 15501}, {"path": "manifest.webmanifest", "sha256": "f60f890501644e436601fca745abf51d51fc656d71e380da33eb1573b9db048e", "bytes": 395}, {"path": "schema/progress.sql", "sha256": "8a34f57284ece6347627a11f4121c8fbf26a044e98494613099d49c1fee603fb", "bytes": 7303}, {"path": "data/content-manifest.json", "sha256": "ebdc4039afdfd7bc5cc1e58a2a9287a1fac1d9830e9224a799dc728d738fcad5", "bytes": 322}, {"path": "icons/icon-192.png", "sha256": "2c917806d8b8689b96511f1425271d4010c06efbde6475af5059327efa53b6f5", "bytes": 769}, {"path": "icons/icon-512.png", "sha256": "6c25da977bbcc96eb7866abc02349b2c17bcf6b7f7106ce59af5b9c08e6630f5", "bytes": 4049}, {"path": "js/a7-exercises.js", "sha256": "1cbf03a73652758007fcaf0ca0385cf214db352565aa605ccfc5acb981462e3d", "bytes": 11815}, {"path": "js/a8-study.js", "sha256": "94d7fccc55469fa4ab61444933319fa81b99e2250b73d10b202ab82ce8175537", "bytes": 5360}, {"path": "js/a9-game.js", "sha256": "60cdb10a34d79ec2498c76d2b0b43e3c9f9dc1f2d316ba04c39a65b4739f83cc", "bytes": 4401}, {"path": "js/a9-stats.js", "sha256": "fbe014d18156a4d6900c06a9dc18892d1de7d6db9a60b9de82742417a7cfc4a4", "bytes": 9118}, {"path": "js/actions.js", "sha256": "f0459a0b5e0298bcdbf92c1405141491f72eff2817b064de6985a0ff706c0307", "bytes": 937}, {"path": "js/app.js", "sha256": "150a3dc5929809e7434e4ebfb63b5ce65cf005b107c5292c570b3d3ecc09c8cc", "bytes": 91546}, {"path": "js/content-compatibility.js", "sha256": "c3c8413323fe8c5a563f6acb1f1294103a75af3214dc2fd6b3eed78141a7be25", "bytes": 2412}, {"path": "js/core.js", "sha256": "f6123a3aaf0766e9e74bdc4592901f0e313608ef2bd7fe85c0593b10852d7f8b", "bytes": 3182}, {"path": "js/learning.js", "sha256": "b3189fb29117188cd6fafa5ea904886137b7a8a63f30949315e9a2a648a86d06", "bytes": 9185}, {"path": "js/priority.js", "sha256": "a94d639bf51542dbadd28572566901169f23a75ce17db9f6101009b58a27cf74", "bytes": 3472}, {"path": "js/progress-store.js", "sha256": "0df08a8d0c7b0feec9b6fcd469a37b64c12062b80d1c9fcf574f7b259635c682", "bytes": 49340}, {"path": "js/pwa.js", "sha256": "264c6026d51b66b3b529e87eb9e2e19b410f6679d1c485022780aed958764cc5", "bytes": 5219}, {"path": "js/question-index.js", "sha256": "915ce27abcaeba0911f6ceb4ff8e5afee0c5cdb478e12ad136e229345cde3e8d", "bytes": 2846}, {"path": "js/questions.js", "sha256": "c725bcca05f44055abe58820ac14cd8b61d12de4b23e1fc3d88fe36e552a3a9b", "bytes": 8340}, {"path": "js/runtime.js", "sha256": "76bce6fcf2faa7efb25d1cf27e8bde549aef8f68fcb800d6d4a3aad6c827f562", "bytes": 2102}, {"path": "js/snapshot-store.js", "sha256": "3d52bdc2e9bbdca414e701e7a6eb1662758eed5305c8e3659ffa3137d4e9ec52", "bytes": 7927}, {"path": "js/words-store.js", "sha256": "6ba57a98e75894dd7590e8f71655c32fdfa426525ff9f85c3bb430144e99f573", "bytes": 12795}, {"path": "vendor/sql.js/LICENSE", "sha256": "60a3f6e4d7b29b4321359e683b36cf198d24f58e24582070f56e6fa89d5ee2be", "bytes": 2199}, {"path": "vendor/sql.js/manifest.json", "sha256": "33bbb258ca0fbf8c2bf97635b08e7fa3c2cb63e8693751966e2fe42c19e3f6e1", "bytes": 750}, {"path": "vendor/sql.js/sql-wasm.js", "sha256": "b46d4bddfdde8a787fc4764bd0a405cdfdf96fbd77e6a4e95446106826ecfa47", "bytes": 47441}, {"path": "vendor/sql.js/sql-wasm.wasm", "sha256": "0dfeecda2070b36da0cd4f6afa250af9453de528a983770f85b13d5d6b667572", "bytes": 685235}, {"path": "data/words-f60a6ac94939a680155214d1997ba79153de3d5c478743ad2dcb6a0804276bf8.db", "sha256": "f60a6ac94939a680155214d1997ba79153de3d5c478743ad2dcb6a0804276bf8", "bytes": 10194944}, {"path": "worker-sql.js", "sha256": "59ce46f715fda644ea62466427b12a491207c49de80dcd3bde867383261380ba", "bytes": 47670}], "build_id": "45693098acf58f0918976cdcd70ecafe4131db75f5652be710dbb868a89eced5"};
const base = new URL('./', self.location);
const CACHE_PREFIX = `yds-a4:${base.pathname}:`;
const CACHE = `${CACHE_PREFIX}${RELEASE.build_id}`;
const url = path => new URL(path, base).href;
const digest = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('');
let sqlPromise;
async function personalSnapshot(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onupgradeneeded = () => { request.transaction.abort(); resolve(null); };
    request.onerror = () => request.error?.name === 'AbortError' ? resolve(null) : reject(request.error);
    request.onblocked = () => reject(new Error('Kişisel veri bağlantısı engellendi.'));
    request.onsuccess = () => {
      const db = request.result;
      try {
        const tx = db.transaction('snapshots', 'readonly'), store = tx.objectStore('snapshots');
        const current = store.get('current'), previous = store.get('previous');
        tx.oncomplete = () => { db.close(); if (!current.result && previous.result) reject(new Error('Kişisel etkin kayıt eksik.')); else resolve(current.result); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      } catch (error) { db.close(); reject(error); }
    };
  });
}
async function validateContent(get) {
  const wasm = new Uint8Array(await (await get('vendor/sql.js/sql-wasm.wasm')).arrayBuffer());
  sqlPromise ??= initSqlJs({ wasmBinary: wasm });
  const SQL = await sqlPromise;
  const manifest = await (await get('data/content-manifest.json')).json();
  const bytes = new Uint8Array(await (await get(`data/${manifest.database}`)).arrayBuffer());
  const words = new WordsStore(SQL, bytes, manifest);
  try {
    let identities;
    // Kimlik silen veya yeniden eşleyen sürüm, arada yeni cevap verilse bile etkinleşmez.
    for (const name of await caches.keys()) {
      if (!name.startsWith(CACHE_PREFIX) || name === CACHE) continue;
      const old = await caches.open(name), prior = await old.match(url('data/content-manifest.json'));
      if (!prior) continue;
      const oldManifest = await prior.json(), file = await old.match(url(`data/${oldManifest.database}`));
      if (!file) continue;
      if (oldManifest.dataset_id !== manifest.dataset_id || contentSequence(oldManifest.content_version, oldManifest.dataset_id) > contentSequence(manifest.content_version, manifest.dataset_id)) throw new Error('İçerik namespace/sürüm geçişi güvenli değil.');
      const db = new SQL.Database(new Uint8Array(await file.arrayBuffer()));
      try {
        identities ??= words.identityLookup();
        for (const m of rows(db, 'SELECT id,word_id,active FROM meanings')) {
          const next = identities.getMeaning(m.id);
          if (!next || next.word_id !== m.word_id || m.active && (!next.active || !identities.getWord(m.word_id)?.active)) throw new Error('Kalıcı kimlik geçişi ayrı inceleme gerektiriyor.');
        }
      } finally { db.close(); }
    }
    const names = ['yds-a3-progress'];
    if (indexedDB.databases) for (const db of await indexedDB.databases()) if (db.name?.startsWith('yds-a4-test-')) names.push(db.name);
    for (const name of names) {
      const current = await personalSnapshot(name); if (!current) continue;
      if (await digest(current.bytes) !== current.sha256) throw new Error('Kişisel kayıt özeti uyuşmuyor.');
      const db = new SQL.Database(new Uint8Array(current.bytes));
      try {
        checkDatabase(db);
        if (checkContentCompatibility(db, metadata(db), words).issues.length) throw new Error('Kişisel geçmiş yeni içerikle uyumsuz.');
      } finally { db.close(); }
    }
  } finally { words.close(); }
}
async function verify(response, file, retain = false) {
  if (!response?.ok) throw new Error(`Dosya doğrulanamadı: ${file.path}`);
  const bytes = await response.arrayBuffer();
  if (await digest(bytes) !== file.sha256) throw new Error(`Dosya doğrulanamadı: ${file.path}`);
  if (retain) return new Response(bytes, { status: response.status, statusText: response.statusText, headers: response.headers });
}
async function prepare() {
  // Tam paket önce bellekte doğrulanır; başarısız indirme çalışan cache'e dokunmaz.
  const responses = [];
  for (const file of RELEASE.files) {
    const response = await fetch(url(file.path), { cache: 'no-store' });
    const verified = await verify(response, file, true); responses.push([file, verified]);
  }
  const staged = new Map(responses.map(([file, response]) => [file.path, response]));
  await validateContent(async path => staged.get(path).clone());
  const cache = await caches.open(CACHE);
  for (const [file, response] of responses) await cache.put(url(file.path), response);
  await cache.put(url('version.json'), new Response(JSON.stringify(RELEASE), { headers: { 'Content-Type': 'application/json' } }));
}
async function inspectFiles() {
  const cache = await caches.open(CACHE);
  for (const file of RELEASE.files) await verify(await cache.match(url(file.path)), file);
  return { ready: true, cache: CACHE, release: RELEASE };
}
// Aynı anda gelen sekme/odak denetimleri aynı tam kontrolü paylaşır.
// Sonraki bağımsız çağrı yine cache'i okur/hash'ler; süreli güvenlik muafiyeti yoktur.
let inspection = null;
function inspect() {
  inspection ??= inspectFiles().finally(() => { inspection = null; });
  return inspection;
}
self.addEventListener('install', event => event.waitUntil(prepare()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  await inspect();
  // Önceki sağlam cache silinmez. İlk kurulum kontrolü bir sonraki güvenli yenilemede alınır.
  // clients.claim yok: yüklenmiş sayfaya farklı sürüm dosyaları karıştırılmaz.
})()));
self.addEventListener('fetch', event => {
  const requested = new URL(event.request.url);
  if (event.request.method !== 'GET' || requested.origin !== base.origin || !requested.href.startsWith(base.href)) return;
  let path = requested.pathname.slice(base.pathname.length);
  if (!path || path === 'index.html') path = 'index.html';
  const file = RELEASE.files.find(f => f.path === path);
  if (!file && path !== 'version.json') return;
  event.respondWith((async () => {
    if (!file) return new Response(JSON.stringify(RELEASE), { headers: { 'Content-Type': 'application/json' } });
    const cache = await caches.open(CACHE);
    try { return await verify(await cache.match(url(path)), file, true); }
    catch {
      // Yalnız bu worker'ın manifestindeki aynı hash geçerse dosyayı onar.
      // Ağ/özet hatasında farklı sürüm dosyasını sunma; kişisel veriye dokunma.
      try {
        const verified = await verify(await fetch(url(path), { cache: 'no-store' }), file, true);
        try { await cache.put(url(path), verified.clone()); }
        catch { /* Kota doluysa doğrulanmış dosya açılır, inspect hazır demez. */ }
        return verified;
      } catch { return new Response('Çevrimdışı paket eksik veya bozuk. Bağlantı gelince yeniden açın.', { status: 503 }); }
    }
  })());
});
self.addEventListener('message', event => {
  if (!event.ports[0] || !event.source?.url?.startsWith(base.href)) return;
  event.waitUntil((async () => {
    try {
      if (event.data.type === 'INSPECT') event.ports[0].postMessage(await inspect());
      else if (event.data.type === 'REPAIR') { await prepare(); event.ports[0].postMessage(await inspect()); }
      else if (event.data.type === 'ACTIVATE') {
        const clients = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter(c => c.url.startsWith(base.href));
        if (clients.length !== 1 || clients[0].id !== event.source.id || event.data.buildId !== RELEASE.build_id) throw new Error('Güncellemeden önce diğer uygulama sekmelerini kapatın.');
        await inspect();
        const cache = await caches.open(CACHE);
        await validateContent(path => cache.match(url(path)));
        event.ports[0].postMessage({ ready: true }); await self.skipWaiting();
      }
    } catch (error) { event.ports[0].postMessage({ ready: false, error: error.message }); }
  })());
});
