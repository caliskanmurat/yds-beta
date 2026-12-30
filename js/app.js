import { loadRuntime } from './runtime.js';
import { WordsStore } from './words-store.js';
import { SnapshotStore } from './snapshot-store.js';
import { ProgressStore } from './progress-store.js';
import { levels, localDate, planStudy, validExamDate } from './learning.js';
import { dynamicQuestion, matchingForMeaning, matchingStudyGroup } from './questions.js';
import { activateLocalAiRelations, availableRelationCount, contextCard, methodNames, relationshipCard, typedKinds } from './a7-exercises.js';
import { fetchLocal } from './core.js';
import { PwaManager } from './pwa.js';
import { ActionGate, yieldToBrowser } from './actions.js';
import { filterMeanings, screeningAdvice, screeningSample } from './a8-study.js';
import { gameCandidates, gameNames, gameTypes, mixedGameSelection, newGame } from './a9-game.js';
import { analyseProgress } from './a9-stats.js';

const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const labels = { noun: 'İsim', verb: 'Fiil', adjective: 'Sıfat', adverb: 'Zarf', phrasal_verb: 'Öbek fiil', expression: 'İfade', conjunction: 'Bağlaç', preposition: 'Edat', other: 'Diğer' };
const statuses = ['new', 'learning', 'familiar', 'known', 'reinforcing', 'mastered'];
const priorityWarning = 'Geçici çalışma önceliği sınırlı kanıta dayanır; gerçek YDS önem derecesini tam veya doğru yansıtmayabilir. Sınavda çıkma olasılığı değildir.';
let SQL, words, progress, pwa, revealed = false, definitionOpen = false, selectedMatchOptionId = null, shownQuestion, shownMethod, shownRelation, shownContext, pendingEvent, feedback;
const actions = new ActionGate({ changed: writer, failed: error => message(`${error.message} (${error.code ?? 'HATA'}) Kayıt tamamlanmadıysa aynı işlemi yeniden deneyebilirsiniz.`, true) });
let searchText = '', searchLang = 'en', offset = 0, offlineText = 'Çevrimdışı dosyalar denetleniyor…';
let filterState = { pos: [], cefr: [], stars: [], topics: [], examTypes: [], status: [], review: [], evidence: [],
  favorite: false, listId: '', yearFrom: null, yearTo: null, wrongMin: 0 };
let filteredIds = [], screeningRevealed = false;
let gameClock = null, finishingGame = false, statsPeriod = 'day';
const themeMedia = matchMedia('(prefers-color-scheme: dark)');
function theme() {
  const value = progress?.setting('theme', 'system');
  document.documentElement.dataset.theme = value === 'dark' || value === 'system' && themeMedia.matches ? 'dark' : 'light';
}
themeMedia.addEventListener('change', theme);
function message(text, error = false) { $('message').textContent = text; $('message').dataset.error = String(error); }

const tabId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Math.random());
let writerChannel = null, currentStorageName = 'snapshots';
let liveConflictingTab = false, lastConflictTimestamp = 0, lastPingId = null;
let writerRetryTimer = null, acquiringInProgress = false;

function initWriterCoordination(storageName) {
  currentStorageName = storageName;
  if (writerChannel) {
    try { writerChannel.close(); } catch {}
    writerChannel = null;
  }
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    writerChannel = new BroadcastChannel(`yds_writer_${storageName}`);
  } catch {
    writerChannel = null;
    return;
  }
  writerChannel.onmessage = event => {
    const data = event.data;
    if (!data || data.senderTabId === tabId) return;
    const now = Date.now();
    if (data.type === 'PING_WRITER') {
      if (data.storage === currentStorageName && progress?.state.writer) {
        if (Number.isFinite(data.timestamp) && data.timestamp <= now + 1000 && (now - data.timestamp < 3000)) {
          try {
            writerChannel.postMessage({
              type: 'PONG_WRITER',
              senderTabId: tabId,
              pingId: data.pingId,
              timestamp: now,
              storage: currentStorageName
            });
          } catch {}
        }
      }
    } else if (data.type === 'PONG_WRITER') {
      if (data.storage !== currentStorageName) return;
      if (!lastPingId || data.pingId !== lastPingId) return;
      if (!Number.isFinite(data.timestamp) || data.timestamp > now + 1000 || (now - data.timestamp >= 3000)) return;
      liveConflictingTab = true;
      lastConflictTimestamp = now;
      writer();
    } else if (data.type === 'WRITER_RELEASED') {
      if (data.storage !== currentStorageName) return;
      if (!Number.isFinite(data.timestamp) || data.timestamp > now + 1000 || (now - data.timestamp >= 3000)) return;
      liveConflictingTab = false;
      lastConflictTimestamp = 0;
      writer();
      if (progress && !progress.state.writer && !actions.writing && !acquiringInProgress) {
        attemptAutoAcquire('writer_released');
      }
    }
  };
}

function sendPing() {
  if (!writerChannel || !progress) return;
  if (progress.state.recoveryRequired || progress.state.issues.length) return;
  lastPingId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Math.random());
  try {
    writerChannel.postMessage({
      type: 'PING_WRITER',
      senderTabId: tabId,
      pingId: lastPingId,
      timestamp: Date.now(),
      storage: currentStorageName
    });
  } catch {}
}

async function attemptAutoAcquire(reason) {
  if (!progress || progress.state.writer || actions.writing || acquiringInProgress) return false;
  const state = progress.state;
  if (state.recoveryRequired || state.issues.length) {
    if (writerRetryTimer) { clearInterval(writerRetryTimer); writerRetryTimer = null; }
    return false;
  }
  acquiringInProgress = true;
  try {
    const ok = await progress.acquireWriter().catch(() => false);
    if (ok) {
      if (writerRetryTimer) { clearInterval(writerRetryTimer); writerRetryTimer = null; }
      liveConflictingTab = false;
      theme(); render();
      message('Yazma yetkisi otomatik devralındı. Bu sekme çalışmaya hazır.');
      return true;
    }
  } finally {
    acquiringInProgress = false;
  }
  return false;
}

function writer() {
  if (!progress) return;
  const state = progress.state;
  $('writer-status').replaceChildren();
  if (liveConflictingTab && Date.now() - lastConflictTimestamp > 3500) {
    liveConflictingTab = false;
  }
  if (!state.writer) {
    if (state.recoveryRequired || state.issues.length) {
      if (writerRetryTimer) { clearInterval(writerRetryTimer); writerRetryTimer = null; }
      $('writer-status').textContent = 'Kayıtlar korunuyor; veri kurtarması gerekiyor. Ayarlardan mevcut sağlam kopyayı dışa aktarın.';
    } else if (liveConflictingTab) {
      $('writer-status').textContent = 'Başka bir sekme açık ve yazma yetkisine sahip. Çalışmak için diğer sekmeyi kapatıp yetkiyi alın. ';
      const button = document.createElement('button'); button.textContent = 'Kaydı yenile ve yazma yetkisini al';
      button.disabled = actions.writing || acquiringInProgress;
      button.onclick = () => action(async () => {
        acquiringInProgress = true;
        try {
          const ok = await progress.acquireWriter();
          if (ok) {
            liveConflictingTab = false;
            if (writerRetryTimer) { clearInterval(writerRetryTimer); writerRetryTimer = null; }
          }
          theme(); render();
          message(ok ? 'Son kayıtlar yüklendi. Bu sekme çalışmaya hazır.' : 'Diğer sekmeyi kapattıktan sonra veya yenilemeden 20 saniye sonra tekrar deneyin.');
        } finally {
          acquiringInProgress = false;
        }
      }, 'claim', true);
      $('writer-status').append(button);
    } else {
      $('writer-status').textContent = 'Yazma yetkisi otomatik devralınıyor… Lütfen bekleyin. ';
      const button = document.createElement('button'); button.textContent = 'Şimdi devralmayı dene';
      button.disabled = actions.writing || acquiringInProgress;
      button.onclick = () => action(async () => {
        acquiringInProgress = true;
        try {
          const ok = await progress.acquireWriter();
          if (ok) {
            if (writerRetryTimer) { clearInterval(writerRetryTimer); writerRetryTimer = null; }
          }
          theme(); render();
          message(ok ? 'Son kayıtlar yüklendi. Bu sekme çalışmaya hazır.' : 'Diğer sekmeyi kapattıktan sonra veya yenilemeden 20 saniye sonra tekrar deneyin.');
        } finally {
          acquiringInProgress = false;
        }
      }, 'claim', true);
      $('writer-status').append(button);

      if (!writerRetryTimer) {
        sendPing();
        writerRetryTimer = setInterval(async () => {
          if (!progress || progress.state.writer) {
            clearInterval(writerRetryTimer); writerRetryTimer = null; return;
          }
          if (progress.state.recoveryRequired || progress.state.issues.length) {
            clearInterval(writerRetryTimer); writerRetryTimer = null; return;
          }
          if (liveConflictingTab && Date.now() - lastConflictTimestamp > 3500) {
            liveConflictingTab = false;
            writer();
          }
          sendPing();
          if (!liveConflictingTab && !acquiringInProgress) {
            await attemptAutoAcquire('interval_retry');
          }
        }, 1500);
      }
    }
  } else {
    if (writerRetryTimer) { clearInterval(writerRetryTimer); writerRetryTimer = null; }
    liveConflictingTab = false;
  }
  for (const b of document.querySelectorAll('[data-action]')) {
    const pending = actions.pending(b.dataset.action);
    b.disabled = b.dataset.unavailable === 'true' || pending || b.hasAttribute('data-write') && (actions.writing || !state.writer);
    b.setAttribute('aria-busy', String(pending));
  }
}
function action(fn, key = 'view', write = false) { return actions.run(key, fn, { write }); }
function bind(id, fn, write = false) {
  const element = $(id); if (!element) return;
  if (write) element.dataset.write = '';
  element.dataset.action = id;
  element.onclick = () => action(fn, id, write);
}
function page(title, text = '') { return `<header class="page-top"><p class="eyebrow">YDS KELİME</p><h1>${title}</h1>${text ? `<p>${text}</p>` : ''}</header>`; }
function metrics(stats) { return `<div class="metric-row"><div class="metric"><strong>${stats.today}</strong><span>bugünkü kayıt</span></div><div class="metric"><strong>${stats.due}</strong><span>bekleyen tekrar</span></div><div class="metric"><strong>${stats.levels.mastered ?? 0}</strong><span>kalıcı anlam</span></div></div>`; }
function go(path) { if (location.hash === `#${path}`) render(); else location.hash = path; }
function offerChoice(title, detail, options) {
  $('session-choice')?.remove();
  const panel = document.createElement('section');
  panel.id = 'session-choice'; panel.className = 'panel decision-panel';
  panel.innerHTML = `<h2>${esc(title)}</h2><p>${esc(detail)}</p><div class="actions">${options.map(option =>
    `<button id="${option.id}" class="${option.primary ? 'primary' : ''}">${esc(option.label)}</button>`).join('')}</div>`;
  $('view').prepend(panel);
  for (const option of options) bind(option.id, option.run, Boolean(option.write));
  panel.scrollIntoView({ block: 'start' });
}
function offerSessionSwitch(active, label, startSelected, preflight = null, unavailable = null) {
  offerChoice('Açık çalışman var', `${label} seçildi. Kaydedilmiş cevaplar ve tekrar tarihleri korunur.`, [
    { id: 'switch-resume', label: 'Mevcut çalışmaya devam et', run: () => { message('Açık çalışmana devam ediyorsun.'); go('session'); } },
    { id: 'switch-new', label: 'Mevcut çalışmayı bitir ve yeni çalışma başlat', primary: true, write: true,
      run: async () => { const prepared = preflight ? await preflight() : null;
        if (preflight && !prepared.matching) { unavailable(prepared); return; }
        if (active.plan.game) await finishGame(); else await progress.endSession(active.id);
        gameClock = null; feedback = null; pendingEvent = null; selectedMatchOptionId = null;
        await startSelected(prepared); } },
    { id: 'switch-cancel', label: 'İptal', run: () => { $('session-choice')?.remove(); message('Yeni çalışma başlatılmadı.'); } },
  ]);
}
function matchingShortage(words, ids, summary, filtered) {
  const parts = new Map();
  for (const id of ids) {
    const part = words.getMeaning(id)?.part_of_speech;
    parts.set(part, (parts.get(part) ?? 0) + 1);
  }
  const quota = summary.newToday == null ? '' : ` Bugün ${summary.newToday}/${summary.dailyNewLimit} yeni anlam çalışıldı; zamanı gelen tekrar ${summary.dueAvailable}.`;
  const scope = filtered ? ' Filtreler yalnız seçilen anlamlara izin veriyor.' : '';
  if (ids.length < 5) return `Bu çalışma için ${ids.length} uygun anlam var; beş çift için en az beş gerekir.${quota}${scope}`;
  const samePart = Math.max(0, ...parts.values());
  if (samePart < 5) return `Uygun ${ids.length} anlamın aynı sözcük türündeki en büyük grubu ${samePart}; beş çift kurulamıyor.${quota}${scope}`;
  return `Uygun ${ids.length} anlamda aynı sözcük türü yeterli olsa da çeviri, lemma veya ilişki çakışmaları yüzünden ayırt edilebilir beş çift kurulamıyor.${quota}${scope}`;
}
function prepareMatching(mode, examDate, meaningIds) {
  let { ids, summary } = planStudy(words, progress, { mode, examDate, count: 30,
    dailyNewLimit: progress.setting('dailyNewLimit', 30), meaningIds });
  const findGroup = () => {
    const seedIds = ids.join(',');
    return matchingStudyGroup(words, ids, summary.dueSelected ?? 0,
      (id, variant) => seeded(`matching:${words.info.content_version}:${seedIds}:${id}:${variant}`));
  };
  let matching = ids.length >= 5 ? findGroup() : null;
  if (!matching && ids.length >= 5 && meaningIds?.length !== 5) {
    const wider = planStudy(words, progress, { mode, examDate, count: 100,
      dailyNewLimit: progress.setting('dailyNewLimit', 30), meaningIds });
    if (wider.ids.length > ids.length) {
      ids = wider.ids; summary = wider.summary; matching = findGroup();
    }
  }
  return { ids, summary, matching };
}
function matchingUnavailable({ ids, summary }, mode, examDate, meaningIds, active = null) {
  const options = [];
  if (active) options.push({ id: 'matching-resume', label: 'Mevcut çalışmaya devam et', primary: true,
    run: () => go('session') });
  if (ids.length) options.push({ id: 'matching-card', label: 'Kartla çalış', primary: !active, write: true,
    run: () => start(mode, 'card', examDate, meaningIds) });
  options.push({ id: 'matching-cancel', label: 'İptal', run: () => { $('session-choice')?.remove(); message('Yöntem başlatılmadı.'); } });
  offerChoice('Beş güvenli çift bulunamadı',
    `${matchingShortage(words, ids, summary, meaningIds != null)}${ids.length ? ' İstersen kelime kartıyla çalışabilirsin.' : ''}`,
    options);
}
function ensureClock(session) {
  if (gameClock?.sessionId === session.id && gameClock.index === session.plan.index) {
    if (!document.hidden && gameClock.startedAt == null) gameClock.startedAt = performance.now();
    return;
  }
  gameClock = { sessionId: session.id, index: session.plan.index, elapsed: 0,
    startedAt: document.hidden ? null : performance.now() };
}
function elapsedClock() {
  if (!gameClock) return 0;
  return Math.min(3600000, Math.round(gameClock.elapsed
    + (gameClock.startedAt == null ? 0 : performance.now() - gameClock.startedAt)));
}
function pauseClock(force = false) {
  if (!gameClock) return Promise.resolve();
  if (gameClock.startedAt != null) gameClock.elapsed += performance.now() - gameClock.startedAt;
  gameClock.startedAt = null;
  const session = progress?.activeSession();
  if (session?.plan.game && (force || !actions.writing) && gameClock.elapsed > 0 && !gameClock.pendingError) {
    const clock = gameClock, duration = Math.min(3600000, Math.round(clock.elapsed));
    clock.elapsed = 0;
    const previous = clock.pendingCheckpoint ?? Promise.resolve();
    clock.pendingCheckpoint = previous.then(() => progress.checkpointGameSession(session.id, crypto.randomUUID(), duration))
      .catch(error => { clock.elapsed += duration; clock.pendingError = error;
        message(`Oyun süresi kaydedilemedi: ${error.message}`, true); });
  }
  return gameClock.pendingCheckpoint ?? Promise.resolve();
}
async function finishGame() {
  const session = progress.activeSession();
  if (!session?.plan.game || finishingGame) return;
  finishingGame = true;
  const clock = gameClock, elapsed = elapsedClock();
  if (clock) { clock.elapsed = elapsed; clock.startedAt = null; }
  try {
    await clock?.pendingCheckpoint;
    if (clock?.pendingError) { const error = clock.pendingError;
      clock.pendingError = null; clock.pendingCheckpoint = null; throw error; }
    await progress.finishGameSession(session.id, elapsed);
    gameClock = null; pendingEvent = null; feedback = null; go('games');
  } catch (error) {
    if (clock && !document.hidden && location.hash === '#session') clock.startedAt = performance.now();
    throw error;
  } finally { finishingGame = false; }
}
function tile(id, icon, title, text) { return `<button class="tile" id="${id}"><span class="tile-icon" aria-hidden="true">${icon}</span><span class="arrow" aria-hidden="true">↗</span><h3>${title}</h3><p>${text}</p></button>`; }
function home() {
  const stats = progress.statistics(), session = progress.activeSession();
  const counts = words.counts();
  const quota = progress.setting('dailyNewLimit', 30), used = progress.newMeaningCount();
  const screening = progress.screeningResult();
  const suggestion = stats.due ? `${stats.due} vadesi gelmiş anlamın var; önce tekrarlarla başla.`
    : used >= quota ? 'Bugünkü yeni anlam kotan doldu; Hızlı Test veya sözlükle devam edebilirsin.'
      : `Bugün ${Math.max(0, quota - used)} yeni anlam hakkın var. Kısa bir oturum öneriyoruz.`;
  $('view').innerHTML = `<section class="hero"><div><p class="eyebrow">KÜÇÜK ADIMLAR, KALICI ÖĞRENME</p><h1>Her gün,<br>biraz daha ileri.</h1><p class="muted">Kelimeleri anlamlarıyla keşfet.<br>Kendi hızında öğren, zamanı gelince tekrar et.</p><div class="actions"><button class="primary" id="home-start">${session ? 'Çalışmaya devam et' : 'Bugünkü çalışmaya başla'} →</button></div></div><div class="hero-art" aria-hidden="true"><div class="paper"><span></span><span></span><span></span><span></span></div><div class="art-note">Her gün bir adım.</div></div></section>${metrics(stats)}
    <div class="panel"><h2>Bugünkü öneri</h2><p>${esc(suggestion)}</p><p>${session ? 'Yarım kalan oturumun kayıtları korunuyor; devam edebilirsin.' : 'Akıllı Çalışma kart, bağlam ve güvenli test yöntemlerini sırayla önerir.'}</p><div class="actions"><button id="home-smart" class="secondary">${session ? 'Oturuma devam et' : 'Akıllı Çalışma'}</button><button id="home-help">Ne yapmak istiyorsun?</button></div></div>
    ${screening ? `<p class="hint">Seviye taraması: ${screening.answered}/${screening.total} gözlem. ${esc(screeningAdvice(screening))}</p>` : ''}
    <div class="section-title"><h2>Bugün nasıl ilerleyelim?</h2><small>10 anlamlık kısa oturumlar</small></div><div class="grid">${tile('home-quick', 'ϟ', 'Hızlı Test', 'Karışık bir seçkiyle kendini yokla.')}${tile('home-dictionary', '⌕', 'Kelimeleri keşfet', 'İngilizce veya Türkçe ara.')}</div>
    <p class="hint">${counts.words.toLocaleString('tr-TR')} kelime · ${counts.meanings.toLocaleString('tr-TR')} anlam. Bu içerik <strong>üretim adayıdır (production_candidate)</strong>; dil doğruluğu ve içerik yayın onayı henüz yoktur. Araştırma soru adayları kapalıdır; dinamik öğrenme soruları bunlardan ayrıdır. ${priorityWarning}</p>`;
  bind('home-start', () => session ? go('session') : start('permanent', 'card'), true);
  bind('home-smart', () => session ? go('session') : start('permanent', 'smart'), true);
  bind('home-help', () => go('help'));
  bind('home-quick', () => go('games')); bind('home-dictionary', () => go('dictionary'));
}
function study() {
  const date = progress.setting('examDate', ''), active = progress.activeSession();
  const dailyNewLimit = progress.setting('dailyNewLimit', 30), newToday = progress.newMeaningCount();
  $('view').innerHTML = page('Bugün kendine zaman ayır.', 'Az ama düzenli. Önce zamanı gelen anlamlar, ardından yeni olanlar.') +
    (active ? '<div class="panel"><h2>Yarım kalan çalışman var.</h2><button id="resume" class="primary">Devam et</button></div>' : '') +
    `<div class="panel"><h2>Kalıcı öğrenme</h2><p class="muted">10 anlamlık bir oturum. Uzun vadeli tekrar planın bu modda ilerler. Bugün ${newToday}/${dailyNewLimit} yeni anlam çalıştın; zamanı gelen tekrarlar bu sınırdan etkilenmez.</p><div class="actions"><button class="primary" id="cards">Kelime kartları</button><button id="choices">Çoktan seçmeli</button></div></div>
    <div class="panel"><h2>Sınava hazırlık</h2><p class="muted">Ek tekrarlar sınav tarihine göre planlanır; kalıcı tekrarların da zamanı gelmişse önce gösterilir. Kalıcı tekrar takvimin değişmez. Sınavdan önceki son iki günde yeni anlam kotası azaltılır veya kapanır.</p><label for="exam-date">Sınav tarihi</label><input id="exam-date" type="date" min="${localDate(Date.now())}" value="${esc(date)}"><div class="actions"><button id="exam" class="secondary">Sınav çalışmasına başla</button></div><p class="hint">${priorityWarning} Plan yetişme garantisi vermez; eksik kanıt sıfır önem değildir.</p></div>`;
  $('view').insertAdjacentHTML('beforeend', `<div class="panel"><h2>Diğer öğrenme yöntemleri</h2><p class="muted">Eş/zıt ilişkileri doğrulama bekler; şu anda seçildiğinde açıklama ve kart seçeneği sunulur. Bağlam yöntemi aynı anlama bağlı özgün örnekleri kullanır.</p><div class="actions">${[
    ['reverse', 'Türkçe → İngilizce kart'], ['synonym', 'Eş anlam'],
    ['antonym', 'Zıt anlam'], ['context', 'Bağlam İçinde Öğrenme']]
    .map(([id, label]) => `<button id="${id}">${label}</button>`).join('')}</div></div>`);
  $('view').insertAdjacentHTML('beforeend', `<div class="panel"><h2>Çalışmanı seç</h2><p class="muted">Mod, nasıl ilerleyeceğini; yöntem, sorunun nasıl görüneceğini belirler. Beş oyun için Oyunlar ekranını açabilirsin.</p><div class="study-options"><label>Çalışma modu<select id="study-mode"><option value="permanent">Kalıcı öğrenme</option><option value="exam">Sınav odaklı kelime çalışması</option><option value="free">Serbest çalışma</option><option value="quick_test">Hızlı Test</option></select></label><label>Öğrenme yöntemi<select id="study-method"><option value="smart">Akıllı Çalışma (otomatik)</option>${['card','reverse','choice','synonym','antonym','context'].map(id => `<option value="${id}">${esc(methodNames[id])}</option>`).join('')}</select></label></div><button id="study-custom" class="primary">Seçili çalışmayı başlat</button><p class="fine">Sınav modu için üstteki tarihi seç. Serbest çalışma da yeni anlam kotasını ve ortak geçmişi korur.</p></div>`);
  bind('resume', () => go('session')); bind('cards', () => start('permanent', 'card'), true); bind('choices', () => start('permanent', 'choice'), true);
  for (const method of ['reverse', 'synonym', 'antonym', 'context']) {
    bind(method, () => start('permanent', method), true);
  }
  bind('exam', async () => {
    const examDate = $('exam-date').value;
    if (!validExamDate(examDate, Date.now())) throw new Error('Bugün veya gelecekte geçerli bir sınav tarihi seçin.');
    await start('exam', 'choice', examDate);
  }, true);
  bind('study-custom', async () => {
    const mode = $('study-mode').value, method = $('study-method').value;
    const examDate = mode === 'exam' ? $('exam-date').value : null;
    if (mode === 'exam') {
      if (!validExamDate(examDate, Date.now())) throw new Error('Bugün veya gelecekte geçerli bir sınav tarihi seçin.');
    }
    await start(mode, method, examDate);
  }, true);
}
function games() {
  const records = progress.gameRecords(), active = progress.activeSession();
  const descriptions = { quick: '10 güvenli anlam sorusu.', timed: '60 saniye görünür aktif süre; arka planda durur.',
    endless: 'Sen bitirene kadar yeni soru.', streak: 'İlk yanlışta seri biter.',
    mixed: 'Güvenli beş çiftli eşleştirme ve anlam soruları.', weak: 'Gerçek yanlışlarına ve tekrar düşüşlerine dön.' };
  $('view').innerHTML = page('Kelime oyunları', 'Puanların öğrenme seviyenden ayrıdır; yalnız nesnel doğru cevap puan getirir.') +
    (active ? `<div class="panel"><p>Yarım kalan ${esc(gameNames[active.plan.game?.type] ?? 'çalışma')} oturumun var.</p><button id="game-resume" class="primary">Devam et</button></div>` : '') +
    `<div class="panel"><label for="game-difficulty">Seçki</label><select id="game-difficulty"><option value="standard">Genel</option><option value="review">Çalışılmış anlamlar</option></select><p class="fine">Çalışılmış seçki ve Zayıf Kelimeler için yeterli güvenli soru yoksa oyun başlatılmaz; kart veya genel Hızlı Test önerilir. Bu seçenek içerik zorluk düzeyi iddiası değildir.</p></div>
    <div class="grid">${gameTypes.map(type => tile(type === 'quick' ? 'quick-start' : `game-${type}`, 'ϟ', gameNames[type], descriptions[type])).join('')}</div>
    <div class="panel"><h2>Kişisel rekorlar</h2>${records.length ? [...new Map(records.map(row => [row.game_type, row])).values()]
      .map(row => `<p>${esc(gameNames[row.game_type.split(':')[0]] ?? row.game_type)} · ${row.game_type.endsWith(':review') ? 'Çalışılmış' : 'Genel'}: <strong>${Math.max(...records.filter(x => x.game_type === row.game_type).map(x => x.score))}</strong> puan</p>`).join('')
      : '<p class="muted">Henüz tamamlanmış oyun yok.</p>'}<p class="hint">Doğru +100; her beş ardışık doğru +50. Yanlışta eksi puan yok, seri sıfırlanır. Atlama ayrı kaydedilir. ${priorityWarning}</p></div>`;
  bind('game-resume', () => go('session'));
  for (const type of gameTypes) bind(type === 'quick' ? 'quick-start' : `game-${type}`,
    () => startGame(type, $('game-difficulty').value), true);
}
async function startGame(type, difficulty = 'standard') {
  if (type === 'mixed') {
    message('Karışık Test kullanımdan kaldırılmıştır. Diğer beş oyunu deneyebilirsin.', true);
    return;
  }
  const active = progress.activeSession();
  if (active) {
    if (active.plan.game?.type === type && active.plan.game.difficulty === difficulty) {
      message('Bu oyun zaten açık; kaldığın yerden devam ediyorsun.'); go('session'); return;
    }
    if (type === 'weak' || difficulty === 'review') {
      await words.prepareQuestions();
      if (!gameCandidates(words, progress.filterProgress(), type, difficulty, { count: 10 }).length) {
        message('Bu seçki için yeterli güvenli nesnel soru yok. Açık çalışman korunuyor; genel Hızlı Test veya kartları deneyebilirsin.', true);
        return;
      }
    }
    offerSessionSwitch(active, `${gameNames[type]} · ${difficulty === 'review' ? 'Çalışılmış' : 'Genel'}`,
      () => startGame(type, difficulty)); return;
  }
  message('Güvenli oyun soruları hazırlanıyor…'); await yieldToBrowser();
  await words.prepareQuestions();
  const count = ['timed', 'endless', 'streak', 'mixed'].includes(type) ? 100 : 10;
  const ids = gameCandidates(words, progress.filterProgress(), type, difficulty, { count });
  if (!ids.length) {
    message(type === 'weak' || difficulty === 'review'
      ? 'Bu seçki için yeterli güvenli nesnel soru yok. Genel Hızlı Test veya kelime kartlarını deneyebilirsin.'
      : 'Güvenli nesnel soru bulunamadı. Kelime kartlarıyla çalışabilirsin.', true); return;
  }
  const sessionId = crypto.randomUUID(), game = newGame(type, difficulty);
  let matchingSnapshot = null, selectedIds = ids;
  if (type === 'mixed') {
    const selection = mixedGameSelection(words, ids, id => seeded(`${sessionId}:${id}`));
    if (!selection) { message('Güvenli beş çiftli eşleştirme bulunamadı. Genel Hızlı Test veya kart çalışmasını deneyebilirsin.', true); return; }
    matchingSnapshot = selection.snapshot; selectedIds = selection.ids;
  }
  await progress.createSession('quick_test', sessionId, { ids: selectedIds, method: 'choice', game, questionFormatVersion: 3,
    ...(matchingSnapshot ? { matchingSnapshot } : {}) });
  feedback = null; pendingEvent = null; gameClock = null; definitionOpen = false; revealed = false;
  message(''); go('session');
}
async function start(mode, method, examDate, meaningIds = null, preparedMatching = null) {
  if (method === 'matching') {
    offerChoice('Eşleştirme kullanımdan kaldırıldı',
      'Kelime eşleştirme yöntemi güncel sürümde kullanımdan kaldırılmıştır. Kaydedilmiş geçmişin korundu; kelime kartları veya beş seçenekli çoktan seçmeli testi seçebilirsin.', [
        { id: 'retire-card', label: 'Kartla çalış', primary: true, write: true,
          run: () => start(mode, 'card', examDate, meaningIds) },
        { id: 'retire-choice', label: 'Çoktan seçmeliye geç', write: true,
          run: () => start(mode, 'choice', examDate, meaningIds) },
        { id: 'retire-cancel', label: 'İptal', run: () => { $('session-choice')?.remove(); message('Yöntem başlatılmadı.'); } },
      ]); return;
  }
  if (['synonym', 'antonym'].includes(method) && availableRelationCount(words, method) === 0) {
    offerChoice(`${methodNames[method]} henüz kullanılamıyor`,
      'Üretimde uygunluğu doğrulanmış anlam ilişkisi yok. Bu yöntem çalışıyor gibi gösterilmez; istersen İngilizce → Türkçe kart açabilirsin.', [
        { id: 'relation-card', label: 'Kartla çalış', primary: true, write: true,
          run: () => start(mode, 'card', examDate, meaningIds) },
        { id: 'relation-cancel', label: 'İptal', run: () => { $('session-choice')?.remove(); message('Yöntem başlatılmadı.'); } },
      ]); return;
  }
  const active = progress.activeSession();
  if (active) {
    if (!active.plan.game && meaningIds == null && active.mode === mode
      && active.plan.method === method && (active.plan.examDate ?? null) === (examDate ?? null)) {
      message('Bu çalışma zaten açık; kaldığın yerden devam ediyorsun.'); go('session'); return;
    }
    offerSessionSwitch(active, `${methodNames[method]} · ${mode === 'exam' ? 'Sınav' : mode === 'free' ? 'Serbest' : mode === 'quick_test' ? 'Hızlı Test' : 'Kalıcı öğrenme'}`,
      prepared => start(mode, method, examDate, meaningIds, prepared),
      method === 'matching' ? async () => { await words.prepareQuestions(); return prepareMatching(mode, examDate, meaningIds); } : null,
      method === 'matching' ? result => matchingUnavailable(result, mode, examDate, meaningIds, active) : null); return;
  }
  if (mode === 'quick_test' && method === 'choice' && meaningIds == null) return startGame('quick');
  const origin = location.hash;
  message('Çalışma hazırlanıyor…');
  await yieldToBrowser();
  if (['choice', 'matching', 'smart'].includes(method)) await words.prepareQuestions();
  let { ids, summary, matching } = method === 'matching'
    ? preparedMatching ?? prepareMatching(mode, examDate, meaningIds)
    : planStudy(words, progress, { mode, examDate, count: 10,
      dailyNewLimit: progress.setting('dailyNewLimit', 30), meaningIds });
  if (!ids.length) { message(method === 'matching' ? matchingShortage(words, ids, summary, meaningIds != null)
    : summary.newAvailable && summary.newToday >= summary.dailyNewLimit
    ? 'Bugünkü yeni anlam sınırına ulaştın. Zamanı gelen tekrar yok; yarın devam edebilir veya Hızlı Test yapabilirsin.'
    : 'Zamanı gelen tekrar veya yeni anlam kalmadı. Sözlüğü keşfedebilir ya da Hızlı Test yapabilirsin.'); return; }
  const sessionId = crypto.randomUUID();
  if (method === 'matching' && !matching) {
    matchingUnavailable({ ids, summary }, mode, examDate, meaningIds); return;
  }
  const matchingSnapshot = matching?.snapshot ?? null;
  const studyIds = matching ? matching.ids
    : ids;
  if (matching) {
    if (summary.newToday == null) summary = { ...summary, sessionQuota: 5 };
    else {
      const due = new Set(ids.slice(0, summary.dueSelected ?? 0));
      const newIds = studyIds.filter(id => !due.has(id));
      summary = { ...summary, sessionQuota: 5, dueSelected: studyIds.length - newIds.length,
        newSelected: newIds.length,
        evidenceSelected: newIds.filter(id => words.priorityHint?.(words.getMeaning(id).word_id)?.hint != null).length,
        unknownSelected: newIds.filter(id => words.priorityHint?.(words.getMeaning(id).word_id)?.hint == null).length };
    }
  }
  if (mode === 'exam' && examDate) await progress.setSetting('examDate', examDate);
  await progress.createSession(mode, sessionId, { ids: studyIds, method, examDate: examDate ?? null, questionFormatVersion: 3,
    planSummary: summary, ...(matchingSnapshot ? { matchingSnapshot } : {}) });
  feedback = null; revealed = false; definitionOpen = false; selectedMatchOptionId = null; pendingEvent = null;
  if (location.hash === origin) { message(''); go('session'); }
  else message('Çalışman hazır. Çalış ekranından devam edebilirsin.');
}
function seeded(text) { let n = [...text].reduce((x, c) => (Math.imul(x, 31) + c.charCodeAt(0)) >>> 0, 17); return () => { n = (Math.imul(n, 1664525) + 1013904223) >>> 0; return n / 4294967296; }; }
function sessionView() {
  if (feedback) {
    const active = progress.activeSession(), game = active?.plan.game;
    if (game) ensureClock(active);
    const correct = feedback.options?.find(option => option.is_correct);
    const wrong = feedback.options?.find(option => option.id === feedback.selectedOptionId && !option.is_correct);
    const others = feedback.options?.filter(option => option !== correct && option !== wrong) ?? [];
    const primaryResult = `<div class="feedback-options" aria-label="Cevap sonucu">
      ${wrong ? `<div class="feedback-option incorrect"><span>✕ Seçtiğin yanlış seçenek</span><strong>${esc(wrong.option_text)}</strong></div>` : ''}
      <div class="feedback-option correct"><span>✓ ${correct ? 'Doğru seçenek' : 'Türkçe karşılığı'}</span><strong>${esc(correct?.option_text ?? feedback.meaning.meaning_tr)}</strong></div>
    </div>`;
    const otherOptions = others.length ? `<details class="feedback-details"><summary>Diğer seçenekler (${others.length})</summary><ul>${others.map(option => `<li>${esc(option.option_text)}</li>`).join('')}</ul></details>` : '';
    const shownExamples = words.examples(feedback.meaning.id, 25);
    const example = item => `<div class="feedback-example"><p lang="en">${esc(item.sentence_en)}</p><p lang="tr">${esc(item.sentence_tr)}</p></div>`;
    const firstExample = shownExamples[0] ? `<section class="feedback-first-example" aria-label="İlk örnek cümle">${example(shownExamples[0])}</section>` : '';
    const otherExamples = shownExamples.length > 1 ? `<details class="feedback-details"><summary>Diğer örnekler (${shownExamples.length - 1})</summary>${shownExamples.slice(1).map(example).join('')}</details>` : '';
    $('view').innerHTML = `<div class="feedback feedback-card"><h2 role="status">${esc(feedback.title)}</h2>
      <p class="feedback-word" lang="en">${esc(feedback.word.lemma)}</p>
      ${primaryResult}${!feedback.options?.length && feedback.selected ? `<p class="muted">Seçtiğin yanıt: ${esc(feedback.selected)}</p>` : ''}
      ${firstExample}
      ${game ? `<div class="feedback-score"><span><strong>${game.score}</strong> puan</span><span>${game.streak} doğru seri</span><span id="game-timer" role="timer"></span></div>` : ''}
      <button id="next" class="primary">${active ? 'Sonraki anlam →' : game || progress.gameRecords().some(x => x.session_id === feedback.sessionId) ? 'Oyun sonucuna dön' : 'Oturum tamamlandı · Ana sayfa'}</button>
      ${otherOptions}${otherExamples}</div>`;
    bind('next', () => { const wasGame = game || progress.gameRecords().some(x => x.session_id === feedback.sessionId); feedback = null; revealed = false; definitionOpen = false; selectedMatchOptionId = null; pendingEvent = null; active ? render() : go(wasGame ? 'games' : 'home'); }); return;
  }
  const s = progress.activeSession();
  if (!s) { $('view').innerHTML = page('Çalışman tamamlandı.') + '<div class="panel"><p>Her kayıt ilerleme geçmişinde saklanır.</p><button id="done">Ana sayfaya dön</button></div>'; bind('done', () => go('home')); return; }
  if (s.plan.method === 'matching' || s.plan.game?.type === 'mixed') {
    const isGame = Boolean(s.plan.game);
    $('view').innerHTML = page('Yöntem kullanımdan kaldırıldı.') +
      `<div class="panel">
        <p>Eşleştirme ve Karışık Test yöntemleri güncel sürümde kullanımdan kaldırılmıştır. Önceki cevapların ve tekrar geçmişin korundu.</p>
        <p class="fine">Yeni çalışma için kelime kartları veya beş seçenekli çoktan seçmeli testi tercih edebilirsin.</p>
        <div class="actions">
          <button id="retired-end" class="primary">Oturumu kapat</button>
          <button id="retired-to-card">Kartla devam et</button>
          <button id="retired-to-choice">Çoktan seçmeliye geç</button>
        </div>
      </div>`;
    bind('retired-end', async () => {
      if (isGame) await finishGame(); else await progress.endSession(s.id);
      gameClock = null; feedback = null; selectedMatchOptionId = null; pendingEvent = null;
      message('Eski oturum kapatıldı. Kaydedilmiş cevapların korundu.'); go('study');
    }, true);
    bind('retired-to-card', async () => {
      const ids = s.plan.ids.slice(s.plan.index);
      if (isGame) await finishGame(); else await progress.endSession(s.id);
      gameClock = null; feedback = null; selectedMatchOptionId = null; pendingEvent = null;
      await start(s.mode === 'quick_test' ? 'permanent' : s.mode, 'card', s.plan.examDate, ids.length ? ids : null);
    }, true);
    bind('retired-to-choice', async () => {
      const ids = s.plan.ids.slice(s.plan.index);
      if (isGame) await finishGame(); else await progress.endSession(s.id);
      gameClock = null; feedback = null; selectedMatchOptionId = null; pendingEvent = null;
      await start(s.mode === 'quick_test' ? 'permanent' : s.mode, 'choice', s.plan.examDate, ids.length ? ids : null);
    }, true);
    return;
  }
  if (s.plan.contentVersion !== words.info.content_version) {
    $('view').innerHTML = page('İçerik güncellendi.') + '<div class="panel"><p>Önceki cevapların korundu. Eski soruları yeni içerikle değerlendirmemek için bu oturumu kapatıp yeni çalışma başlat.</p><button id="end-session">Oturumu kapat</button></div>';
    bind('end-session', async () => { if (s.plan.game) await finishGame(); else { await progress.endSession(s.id); go('study'); } }, true); return;
  }
  if (s.plan.game && s.plan.index >= s.plan.ids.length) {
    $('view').innerHTML = page('Yeni güvenli sorular', 'Bu oyunda aynı anlamı tekrar sormadan devam edebilirsin.') +
      '<div class="panel"><p id="game-timer"></p><div class="actions"><button id="more-game" class="primary">Yeni sorularla devam et</button><button id="end-session">Oyunu bitir</button></div></div>';
    ensureClock(s);
    bind('more-game', async () => {
      await pauseClock(true);
      if (gameClock?.pendingError) { const error = gameClock.pendingError;
        gameClock.pendingError = null; gameClock.pendingCheckpoint = null; throw error; }
      const ids = gameCandidates(words, progress.filterProgress(), s.plan.game.type, s.plan.game.difficulty,
        { count: 100, used: s.plan.ids, questionFormatVersion: s.plan.questionFormatVersion ?? 2 });
      if (!ids.length) { await finishGame(); message('Yeni güvenli ve farklı soru kalmadı. Oyun sonucun kaydedildi.'); return; }
      await progress.extendGameSession(s.id, ids); gameClock = null; render();
    }, true);
    bind('end-session', finishGame, true); return;
  }
  ensureClock(s);
  const m = words.getMeaning(s.plan.ids[s.plan.index]), w = words.getWord(m.word_id);
  const requested = s.plan.method, random = seeded(`${s.id}:${s.plan.index}`);
  const selected = s.plan.game?.type === 'mixed' && s.plan.index < (s.plan.matchingSnapshot?.options.length ?? 4) ? 'matching'
    : requested === 'smart' ? ['card', 'context', 'choice', 'reverse'][s.plan.index % 4] : requested;
  shownMethod = selected; shownQuestion = null; shownRelation = null; shownContext = null;
  if (selected === 'choice') shownQuestion = dynamicQuestion(words, m.id, random, s.plan.questionFormatVersion ?? 2);
  else if (selected === 'matching' && s.plan.matchingSnapshot) shownQuestion = matchingForMeaning(words, s.plan.matchingSnapshot, m.id);
  else if (selected === 'context') shownContext = contextCard(words, m.id, progress.contextReviewCount(m.id));
  else if (['synonym', 'antonym'].includes(selected)) shownRelation = relationshipCard(words, m.id, selected);
  if (selected !== 'card' && selected !== 'reverse' && !shownQuestion && !shownRelation && !shownContext) shownMethod = 'card';
  const fallback = shownMethod !== selected;
  const matching = shownQuestion?.kind?.startsWith('a7-matching-');
  const matchingCount = shownQuestion?.options.length === 4 ? 'Dört' : 'Beş';
  const heading = shownMethod === 'reverse' ? m.meaning_tr : w.lemma;
  const contextSentence = shownContext ? `${esc(shownContext.sentenceEn.slice(0, shownContext.targetStart))}<mark>${esc(shownContext.targetForm)}</mark>${esc(shownContext.sentenceEn.slice(shownContext.targetEnd))}` : '';
  const revealedContent = shownRelation
    ? `<p class="translation">${esc(shownRelation.answers.join(', '))}</p>`
    : shownContext ? `<p class="translation">${esc(m.meaning_tr)}</p><p>${esc(shownContext.sentenceTr)}</p>`
      : shownMethod === 'reverse' ? `<p class="translation" lang="en">${esc(w.lemma)}</p>${examples(m.id)}`
      : `<p class="translation">${esc(m.meaning_tr)}</p>${examples(m.id)}`;
  const prompt = shownMethod === 'choice' ? 'Bu anlamın Türkçe karşılığı hangisi?'
    : matching ? `${matchingCount} İngilizce kelimeyi ${matchingCount.toLocaleLowerCase('tr-TR')} Türkçe karşılıkla eşleştir. Vurgulanan kelimenin karşılığını seçip kaydet.`
      : shownContext ? 'Cümlede vurgulanan kelimenin bu bağlamdaki Türkçe anlamını hatırla.'
        : shownRelation ? `${shownMethod === 'synonym' ? 'Eş' : 'Zıt'} anlamlı kelimeyi tahmin et; sonra yanıtı aç.` : '';
  const definition = `<div class="definition-control"><button id="definition-toggle" type="button" aria-expanded="${definitionOpen}">${definitionOpen ? 'İngilizce açıklamayı kapat' : 'İngilizce açıklamayı aç'}</button>${definitionOpen ? `<p id="definition" class="muted" lang="en">${esc(m.definition_en ?? 'Açıklama kaydı yok.')}</p>` : ''}</div>`;
  const objective = shownQuestion ? `<p>${prompt}</p>` : prompt ? `<p>${prompt}</p>${shownRelation?.aiLocal ? '<p class="hint" id="ai-local-notice">Yalnız yerel AI içerik pilotu. Model kimliği doğrulanmadı; insan doğrulaması veya üretim onayı değildir.</p>' : ''}` : '';
  const displayOptions = shownQuestion?.options ?? [];
  const options = matching ? `<div class="match-board"><div><strong>İngilizce kelimeler</strong>${[...shownQuestion.options].sort((a, b) => a.word_text.localeCompare(b.word_text, 'en')).map(o => `<span class="match-word${o.is_correct ? ' target' : ''}${s.plan.ids.indexOf(o.meaning_id) < s.plan.index ? ' done' : ''}">${esc(o.word_text)}</span>`).join('')}</div><div><strong>Türkçe karşılıklar</strong>${shownQuestion.options.map(o => `<button class="choice${selectedMatchOptionId === o.id ? ' selected' : ''}" data-match-option="${o.id}" aria-pressed="${selectedMatchOptionId === o.id}">${esc(o.option_text)}</button>`).join('')}</div></div><button id="match-submit" class="primary" ${selectedMatchOptionId == null ? 'disabled' : ''}>Bu çifti kaydet</button>`
    : shownQuestion ? `<div class="choice-list">${displayOptions.map((o, i) => `<button class="choice" data-option="${o.id}"><span>${'ABCDE'[i]}</span><span>${esc(o.option_text)}</span></button>`).join('')}</div>` : '';
  $('view').innerHTML = `<div class="study-head"><span>${s.plan.game ? esc(gameNames[s.plan.game.type]) : s.mode === 'exam' ? 'Sınava hazırlık' : s.mode === 'quick_test' ? 'Hızlı Test' : s.mode === 'free' ? 'Serbest çalışma' : 'Kalıcı öğrenme'} · ${s.plan.index + 1}${s.plan.game && ['endless', 'timed', 'streak'].includes(s.plan.game.type) ? '' : ` / ${s.plan.ids.length}`} · ${esc(methodNames[shownMethod])}</span><button id="end-session">Bitir</button></div><progress value="${s.plan.index}" max="${s.plan.ids.length}" aria-label="Oturum ilerlemesi"></progress>${s.plan.game ? `<p class="game-score"><strong>${s.plan.game.score}</strong> puan · ${s.plan.game.streak} doğru seri · ${s.plan.game.correct} doğru · ${s.plan.game.incorrect} yanlış</p><p id="game-timer" class="hint"></p>` : ''}${s.mode === 'exam' && s.plan.planSummary?.examDays != null ? `<p id="session-exam-summary" class="hint">Sınava ${s.plan.planSummary.examDays} gün kaldı; bu oturumda ${s.plan.planSummary.dueSelected} tekrar ve ${s.plan.planSummary.newSelected} yeni anlam var.</p>` : ''}
    <div class="panel study-card"><p class="eyebrow">${esc(labels[m.part_of_speech])} · ${esc(m.cefr_level ?? 'Seviye bilinmiyor')}</p><h2>${esc(heading)}</h2><button id="study-favorite" class="inline-link" aria-pressed="${progress.isFavorite(w.id)}">${progress.isFavorite(w.id) ? '★ Favorilerden çıkar' : '☆ Favorilere ekle'}</button>${definition}${objective}${shownContext ? `<p class="context-sentence" lang="en">${contextSentence}</p>` : ''}${!shownQuestion ? !revealed ? `<button id="reveal" class="secondary">${shownContext ? 'Anlamını Göster' : 'Yanıtı göster'}</button>` : `<div class="answer">${revealedContent}</div>` : ''}</div>
    ${options}${!shownQuestion && revealed ? shownContext ? '<div class="actions"><button id="unknown">Bilmiyorum</button><button id="known" class="primary">Biliyorum</button></div>' : '<div class="actions"><button id="unknown">Bilemedim</button><button id="hard">Zorlandım</button><button id="known" class="primary">Bildim</button></div>' : ''}
    <button id="skip" class="inline-link">Bu anlamı atla</button>${fallback ? `<p class="hint">${esc(methodNames[selected])} için güvenli içerik bulunamadı. İngilizce → Türkçe kartla devam ediyoruz; değerlendirmen öz bildirim olarak saklanacak.</p>` : ''}`;
  if (shownQuestion && !matching) {
    const card = document.querySelector('.study-card');
    card.classList.add('study-card-choice');
    const tools = document.createElement('details');
    tools.className = 'session-tools';
    tools.innerHTML = '<summary>Ek bilgiler ve işlemler</summary>';
    for (const selector of ['#study-favorite', '.definition-control', '#session-exam-summary']) {
      const item = document.querySelector(selector);
      if (item) tools.append(item);
    }
    $('skip').after(tools);
  }
  bind('definition-toggle', () => { definitionOpen = !definitionOpen; render(); document.querySelector('.session-tools')?.setAttribute('open', ''); });
  bind('study-favorite', async () => { await progress.setFavorite(w.id, !progress.isFavorite(w.id)); render(); document.querySelector('.session-tools')?.setAttribute('open', ''); }, true);
  bind('reveal', () => { revealed = true; render(); });
  for (const b of document.querySelectorAll('[data-match-option]')) b.onclick = () => {
    selectedMatchOptionId = Number(b.dataset.matchOption); render();
  };
  bind('match-submit', () => {
    const chosen = shownQuestion.options.find(x => x.id === selectedMatchOptionId);
    if (!chosen) throw new Error('Önce Türkçe karşılığı seçin.');
    return answer(chosen.is_correct ? 'correct' : 'incorrect', chosen.id);
  }, true);
  for (const result of ['known', 'hard', 'unknown']) bind(result, () => answer(result), true);
  bind('skip', () => answer('skipped'), true);
  bind('end-session', async () => { if (s.plan.game) await finishGame(); else { await progress.endSession(s.id); gameClock = null; pendingEvent = null; feedback = null; selectedMatchOptionId = null; go('home'); } }, true);
  for (const b of document.querySelectorAll('[data-option]')) { b.dataset.write = ''; b.dataset.action = 'answer'; b.onclick = () => action(() => answer(shownQuestion.options.find(x => x.id === Number(b.dataset.option)).is_correct ? 'correct' : 'incorrect', Number(b.dataset.option)), 'answer', true); }
}
async function answer(result, selectedOptionId = null, typedAnswer = null) {
  const s = progress.activeSession(); if (!s) return;
  const elapsed = elapsedClock(), clock = gameClock;
  await clock?.pendingCheckpoint;
  if (clock?.pendingError) { const error = clock.pendingError;
    clock.pendingError = null; clock.pendingCheckpoint = null; throw error; }
  const persisted = progress.activeSession() ?? s;
  if (persisted.plan.game?.type === 'timed' && persisted.plan.game.activeMs + elapsed >= 60000) {
    await finishGame(); return;
  }
  const m = words.getMeaning(s.plan.ids[s.plan.index]);
  pendingEvent ??= { eventId: `${s.id}:${s.plan.index}`, sessionId: s.id, meaningId: m.id, result, reviewedAt: Date.now(),
    durationMs: persisted.plan.game?.type === 'timed' ? Math.min(elapsed, 60000 - persisted.plan.game.activeMs) : elapsed,
    ...(shownQuestion ? { question: { snapshot: shownQuestion, selectedOptionId,
      ...(typedKinds.includes(shownQuestion.kind) ? { typedAnswer } : {}), shownAt: s.plan.shownAt } }
      : { presentedMethod: shownMethod === 'reverse' ? 'card_tr_en' : shownMethod === 'context' ? 'context_learning'
        : shownRelation ? `relation_${shownMethod}` : 'card_en_tr' }) };
  await progress.recordAnswer(pendingEvent);
  const savedResult = pendingEvent.result;
  feedback = { sessionId: s.id, title: { known: 'Bildim', hard: 'Zorlandım', unknown: 'Bilemedim', correct: 'Doğru', incorrect: 'Yanlış', skipped: 'Atlandı' }[savedResult], meaning: m, word: words.getWord(m.word_id),
    options: pendingEvent.question?.snapshot.options ?? null, selectedOptionId: pendingEvent.question?.selectedOptionId ?? null,
    selected: typedKinds.includes(pendingEvent.question?.snapshot.kind) ? pendingEvent.question.typedAnswer
      : pendingEvent.question?.snapshot.options.find(x => x.id === pendingEvent.question.selectedOptionId)?.option_text };
  pendingEvent = null; gameClock = null; message(''); if (location.hash === '#session') render();
}
function examples(id) { return words.examples(id, 2).map(e => `<div class="example"><p lang="en">${esc(e.sentence_en)}</p><small>${esc(e.sentence_tr)}</small></div>`).join(''); }
function dictionary() {
  const data = words.filterData(), lists = progress.customLists();
  const topics = [...new Map(data.topics.map(x => [x.id, x.name_tr]))];
  const checks = (category, items) => `<div class="filter-options">${items.map(([value, label]) => `<label class="check-line"><input type="checkbox" data-filter="${category}" value="${esc(value)}" ${filterState[category].includes(String(value)) ? 'checked' : ''}>${esc(label)}</label>`).join('')}</div>`;
  $('view').innerHTML = page('Bir kelimeyle başlar.', 'İngilizce kelime veya Türkçe anlam ara; sonuçlardan serbest çalışma başlat.') +
    `<form id="search-form" class="search-form"><label for="query">Arama<input id="query" type="search" maxlength="200" value="${esc(searchText)}" placeholder="Örn. plausible / makul" autocomplete="off"></label><label for="language">Dil<select id="language"><option value="en">İngilizce</option><option value="tr">Türkçe</option></select></label><button class="primary">Ara</button></form>
    <details class="panel filter-panel"><summary>Kelime filtreleri</summary><p class="fine">Kategoriler birbiriyle birlikte, aynı kategorideki seçimler alternatif olarak uygulanır. Sınav gözlemi kelime düzeyindedir; anlam kanıtı veya sınav olasılığı değildir.</p>
      <details><summary>Sözcük türü</summary>${checks('pos', Object.entries(labels))}</details>
      <details><summary>CEFR seviyesi</summary>${checks('cefr', ['A1','A2','B1','B2','C1','C2','unknown'].map(x => [x, x === 'unknown' ? 'Bilinmiyor' : x]))}</details>
      <details><summary>Önem yıldızı</summary>${checks('stars', ['1','2','3','4','5','unknown'].map(x => [x, x === 'unknown' ? 'Puan hesaplanmadı' : `${x} yıldız`]))}<p class="fine">Yıldız yalnız kalibre puan varsa türetilir; mevcut eksik puan sıfır değildir. ${priorityWarning}</p></details>
      <details><summary>Konu</summary>${checks('topics', topics.map(([id, name]) => [String(id), name]))}</details>
      <details><summary>Sınav türü ve yıl</summary>${checks('examTypes', ['YDS','e-YDS','KPDS','UDS','YOKDIL','YDT'].map(x => [x,x]))}<div class="filter-years"><label>İlk yıl<input id="year-from" type="number" min="1900" max="2200" value="${filterState.yearFrom ?? ''}"></label><label>Son yıl<input id="year-to" type="number" min="1900" max="2200" value="${filterState.yearTo ?? ''}"></label></div></details>
      <details><summary>Öğrenme ve tekrar</summary>${checks('status', statuses.map((x, i) => [x,levels[i]]))}${checks('review', [['new','Yeni'],['due','Tekrar zamanı'],['later','Daha sonra']])}<label>En az yanlış cevap<input id="wrong-min" type="number" min="0" max="9999" value="${filterState.wrongMin}"></label></details>
      <details><summary>Kanıt ve kaynak türü</summary>${checks('evidence', [['exam_observed','Sınav oturumu gözlemi (kelime düzeyi)'],['academic_candidate','Akademik liste adayı (kelime düzeyi)'],['official_source','Resmî sınav kaynağı bağlantısı'],['academic_source','Akademik kaynak bağlantısı'],['third_party','Üçüncü taraf kaynak'],['original_source','Özgün içerik kaynağı'],['none','Bu tür kanıt kaydı yok']])}</details>
      <label class="check-line"><input id="favorite-only" type="checkbox" ${filterState.favorite ? 'checked' : ''}>Yalnız favoriler</label><label>Özel liste<select id="list-filter"><option value="">Tüm anlamlar</option>${lists.map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select></label>
      <div class="actions"><button id="clear-filters">Filtreleri temizle</button><button id="open-lists">Listeleri yönet</button></div></details>
    <p id="result-count" class="muted" role="status"></p><div class="panel"><div class="study-options"><label>Filtreli çalışma yöntemi<select id="filtered-method"><option value="smart">Akıllı Çalışma</option>${['card','reverse','choice','synonym','antonym','context'].map(id => `<option value="${id}">${esc(methodNames[id])}</option>`).join('')}</select></label><button id="filtered-start" class="primary">Filtrelenenlerle serbest çalış</button></div><p class="fine">Yeni anlam kotası ve ortak tekrar geçmişi korunur.</p></div><div id="results" class="results"></div><div class="actions"><button id="previous">← Önceki</button><button id="more">Sonraki →</button></div>`;
  $('language').value = searchLang;
  $('list-filter').value = filterState.listId;
  $('search-form').onsubmit = e => { e.preventDefault(); searchText = $('query').value; searchLang = $('language').value; offset = 0; results(); };
  for (const input of document.querySelectorAll('[data-filter]')) input.onchange = () => {
    filterState[input.dataset.filter] = [...document.querySelectorAll(`[data-filter="${input.dataset.filter}"]:checked`)].map(x => x.value);
    offset = 0; results();
  };
  $('favorite-only').onchange = () => { filterState.favorite = $('favorite-only').checked; offset = 0; results(); };
  $('list-filter').onchange = () => { filterState.listId = $('list-filter').value; offset = 0; results(); };
  for (const [id, field] of [['year-from','yearFrom'],['year-to','yearTo'],['wrong-min','wrongMin']]) {
    $(id).onchange = () => { filterState[field] = $(id).value === '' ? (field === 'wrongMin' ? 0 : null) : Number($(id).value); offset = 0; results(); };
  }
  bind('clear-filters', () => { filterState = { pos: [], cefr: [], stars: [], topics: [], examTypes: [], status: [], review: [], evidence: [], favorite: false, listId: '', yearFrom: null, yearTo: null, wrongMin: 0 }; offset = 0; dictionary(); });
  bind('open-lists', () => go('lists'));
  bind('filtered-start', () => start('free', $('filtered-method').value, null, filteredIds), true);
  bind('previous', () => { offset = Math.max(0, offset - 20); results(); }); bind('more', () => { offset += 20; results(); }); results();
}
function results() {
  if (filterState.yearFrom != null && filterState.yearTo != null && filterState.yearFrom > filterState.yearTo) {
    $('result-count').textContent = 'İlk yıl son yıldan büyük olamaz.'; $('results').innerHTML = ''; filteredIds = [];
  } else {
    const found = filterMeanings(words, progress, { ...filterState, query: searchText, language: searchLang });
    filteredIds = found.map(x => x.id);
    $('result-count').textContent = `${found.length.toLocaleString('tr-TR')} anlam bulundu.`;
    const evidenceNames = { exam_observed: 'sınav gözlemi (kelime)', academic_candidate: 'akademik liste adayı (kelime)',
      official_source: 'resmî kaynak bağlantısı', academic_source: 'akademik kaynak bağlantısı',
      third_party: 'üçüncü taraf kaynak', original_source: 'özgün içerik kaynağı', none: 'bu tür kanıt kaydı yok' };
    $('results').innerHTML = found.slice(offset, offset + 20).map(row => `<button class="result" data-word="${row.word_id}"><span><strong>${esc(row.lemma)}</strong><small>${esc(row.meaning_tr)} · ${esc(labels[row.part_of_speech])} · ${esc(row.cefr_level ?? 'CEFR bilinmiyor')} · ${esc(levels[statuses.indexOf(row.status)])}</small><small>Kanıt türü: ${esc(row.evidence.map(x => evidenceNames[x]).join(', '))}; doğrulama ayrı değerlendirilir.</small></span><span aria-hidden="true">→</span></button>`).join('') || '<p class="muted">Sonuç bulunamadı. Filtreleri temizleyebilir veya başka bir arama yapabilirsin.</p>';
  }
  $('previous').disabled = !offset;
  $('previous').dataset.unavailable = String(!offset); $('more').dataset.unavailable = String(filteredIds.length <= offset + 20);
  $('more').disabled = filteredIds.length <= offset + 20;
  $('filtered-start').dataset.unavailable = String(filteredIds.length === 0);
  $('filtered-start').disabled = filteredIds.length === 0;
  for (const b of document.querySelectorAll('[data-word]')) b.onclick = () => go(`word/${b.dataset.word}`);
}
function detail(id) {
  const w = words.getWord(id); if (!w) { go('dictionary'); return; }
  const hint = words.priorityHint(id), coverage = hint?.coverage, reliability = hint?.reliability;
  const evidence = coverage?.sessions || coverage?.academicMembership
    ? `${coverage.sessions} gözlemlenen oturum · ${coverage.years} yıl · Akademik liste: ${coverage.academicMembership ? 'üyelik var' : 'kayıt yok'}`
    : 'Sınav gözlemi veya akademik üyelik kanıtı yok; kelime çalışma havuzunda kalır.';
  const trust = reliability?.verification === 'verified_word_evidence' ? 'Kelime kanıtı doğrulanmış' : reliability?.verification === 'no_evidence'
    ? 'Kanıt bulunmuyor' : 'Ön inceleme; insan doğrulaması yok';
  $('view').innerHTML = `<button id="back" class="inline-link">← Sözlüğe dön</button><h1 class="word-heading">${esc(w.lemma)}</h1><p class="muted">Her anlamın öğrenme kaydı ayrıdır. Geçici öncelik ipucu yalnız kelime düzeyindedir; belirli bir anlama sınav kanıtı atamaz.</p><div class="panel"><p>Kanıt kapsamı: ${esc(evidence)}</p><p>Kanıt güvenilirliği: ${esc(trust)}</p><p class="hint">${priorityWarning}</p></div><div class="panel">${words.meaningsForWord(id).map(m => {
    const p = progress.getProgress(m.id), syn = words.relations(m.id, 'synonym', 100), ant = words.relations(m.id, 'antonym', 100);
    const relation = r => r.related_text ?? words.getWord(words.getMeaning(r.meaning_b_id === m.id ? r.meaning_a_id : r.meaning_b_id)?.word_id)?.lemma ?? '';
    return `<section class="meaning"><div class="tags"><span class="tag">${esc(labels[m.part_of_speech])}</span><span class="tag">${esc(m.cefr_level ?? 'CEFR bilinmiyor')}</span><span class="tag">${levels[p?.stage ?? 0]}</span></div><h2>${esc(m.meaning_tr)}</h2><p class="muted" lang="en">${esc(m.definition_en)}</p><p class="fine">Nihai önem puanı: ${m.yds_score == null ? 'hesaplanmadı' : esc(m.yds_score)} · ${m.verification_status === 'verified' ? 'Doğrulanmış anlam' : 'Dil doğrulaması bekliyor'}</p>${examples(m.id)}
      <details><summary>İlişkiler, kullanımlar ve kaynaklar</summary><p>Eş anlam: ${esc(syn.map(relation).join(', ') || 'Kayıt yok')}</p><p>Zıt anlam: ${esc(ant.map(relation).join(', ') || 'Kayıt yok')}</p><p>Kelime ailesi: ${esc(words.families(id).map(r => r.related_text ?? words.getWord(r.word_id === id ? r.related_word_id : r.word_id)?.lemma ?? '').join(', ') || 'Kayıt yok')}</p><p>Birlikte kullanım: ${esc(words.collocations(m.id).map(c => `${c.phrase_en} (${c.phrase_tr ?? ''})`).join(', ') || 'Kayıt yok')}</p>${words.sources(m.id).map(s => `<p class="source">${esc(s.name)}<br>${esc(s.url)}<br>Doğrulama: ${esc(s.verification_status)} · Hak durumu: ${esc(s.license_status ?? 'belirsiz')}</p>`).join('')}</details></section>`;
  }).join('')}</div>`;
  const lists = progress.customLists();
  $('view').querySelector('.word-heading').insertAdjacentHTML('afterend', `<div class="actions"><button id="favorite-toggle" aria-pressed="${progress.isFavorite(id)}">${progress.isFavorite(id) ? '★ Favorilerden çıkar' : '☆ Favorilere ekle'}</button><button id="detail-lists">Özel listeler</button></div>`);
  for (const [index, section] of [...$('view').querySelectorAll('.meaning')].entries()) {
    const meaningId = words.meaningsForWord(id)[index].id;
    if (!lists.length) continue;
    section.insertAdjacentHTML('beforeend', `<div class="study-options"><label>Bu anlamı listeye ekle veya çıkar<select data-list-select="${meaningId}">${lists.map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select></label><button data-list-toggle="${meaningId}">Liste üyeliğini değiştir</button></div>`);
  }
  bind('favorite-toggle', async () => { await progress.setFavorite(id, !progress.isFavorite(id)); detail(id); }, true);
  bind('detail-lists', () => go('lists'));
  for (const button of $('view').querySelectorAll('[data-list-toggle]')) {
    button.dataset.write = ''; button.dataset.action = `list-${button.dataset.listToggle}`;
    button.onclick = () => action(async () => {
      const meaningId = Number(button.dataset.listToggle), listId = $('view').querySelector(`[data-list-select="${meaningId}"]`).value;
      const included = progress.listItems(listId).some(x => x.meaning_id === meaningId);
      await progress.setListItem(listId, meaningId, !included);
      message(included ? 'Anlam listeden çıkarıldı.' : 'Anlam listeye eklendi.');
      detail(id);
    }, button.dataset.action, true);
  }
  bind('back', () => go('dictionary'));
}
function lists() {
  const all = progress.customLists(), items = progress.listItems();
  $('view').innerHTML = page('Kendi kelime listelerin.', 'Listeler anlam kimliğine bağlıdır; öğrenme geçmişini kopyalamaz.') +
    `<form id="create-list" class="panel"><label>Yeni liste adı<input id="new-list-name" maxlength="60" required></label><button class="primary">Liste oluştur</button></form>
    ${all.length ? all.map(list => `<div class="panel"><h2>${esc(list.name)}</h2><p>${items.filter(x => x.list_id === list.id).length} anlam</p><label>Liste adı<input data-rename-input="${esc(list.id)}" maxlength="60" value="${esc(list.name)}"></label><div class="actions"><button data-rename-list="${esc(list.id)}">Adı kaydet</button><button data-open-list="${esc(list.id)}">Bu listeyle çalış</button><button data-delete-list="${esc(list.id)}" class="danger">Listeyi sil</button></div></div>`).join('') : '<p class="muted">Henüz özel liste yok. Sözlükteki anlamlardan bir liste oluşturabilirsin.</p>'}
    <button id="lists-dictionary">Sözlüğe dön</button>`;
  $('create-list').onsubmit = event => { event.preventDefault(); action(async () => {
    await progress.createList($('new-list-name').value); lists(); message('Liste oluşturuldu. Sözlükten anlam ekleyebilirsin.');
  }, 'create-list', true); };
  bind('lists-dictionary', () => go('dictionary'));
  for (const button of $('view').querySelectorAll('[data-open-list]')) button.onclick = () => {
    filterState.listId = button.dataset.openList; searchText = ''; offset = 0; go('dictionary');
  };
  for (const button of $('view').querySelectorAll('[data-rename-list]')) {
    button.dataset.write = ''; button.dataset.action = `rename-${button.dataset.renameList}`;
    button.onclick = () => action(async () => {
      const id = button.dataset.renameList;
      await progress.renameList(id, $('view').querySelector(`[data-rename-input="${id}"]`).value);
      lists(); message('Liste adı kaydedildi.');
    }, button.dataset.action, true);
  }
  for (const button of $('view').querySelectorAll('[data-delete-list]')) {
    button.dataset.write = ''; button.dataset.action = `delete-${button.dataset.deleteList}`;
    button.onclick = () => action(async () => {
      if (!confirm('Bu listeyi ve üyeliklerini silmek istiyor musun? Öğrenme geçmişin korunur.')) return;
      await progress.deleteList(button.dataset.deleteList);
      if (filterState.listId === button.dataset.deleteList) filterState.listId = '';
      lists(); message('Liste silindi; öğrenme geçmişi korundu.');
    }, button.dataset.action, true);
  }
}
function screening() {
  const state = progress.screeningResult();
  if (!state || state.completed) {
    $('view').innerHTML = page('Seviyeni isteğe bağlı yokla.', 'Bu kısa tarama yalnız gerçekten gördüğün anlamlara gözlem yazar; öğrenme düzeyi ve günlük kota değişmez.') +
      `<div class="panel"><h2>İstersen hemen başla</h2><p>30 kelimelik kısa veya 100 kelimelik ayrıntılı örneklem seç. Tanımı açabilir, her kelimeyi atlayabilirsin. Sonuç öneridir; tüm kelimeleri bildiğin varsayılmaz.</p><div class="actions"><button id="screen-30" class="primary">30 kelime</button><button id="screen-100">100 kelime</button><button id="screen-skip">Şimdi atla</button></div></div>
      ${state ? `<div class="panel"><h2>Son tarama</h2><p>${state.answered} yanıtlanan · ${state.known} biliyorum · ${state.hard} emin değilim · ${state.unknown} bilmiyorum</p><p>${esc(screeningAdvice(state))}</p></div>` : ''}`;
    for (const count of [30, 100]) bind(`screen-${count}`, async () => {
      if (progress.activeSession()) { go('session'); return; }
      await progress.startScreening(screeningSample(words, count)); screeningRevealed = false; definitionOpen = false; screening();
    }, true);
    bind('screen-skip', () => go('home'));
    return;
  }
  const m = words.getMeaning(state.currentMeaningId), w = words.getWord(m.word_id);
  $('view').innerHTML = `<div class="study-head"><span>İsteğe bağlı seviye taraması · ${state.index + 1} / ${state.total}</span><button id="screen-end">Taramayı bitir</button></div><progress value="${state.index}" max="${state.total}"></progress>
    <div class="panel study-card"><p class="eyebrow">${esc(labels[m.part_of_speech])} · ${esc(m.cefr_level ?? 'Seviye bilinmiyor')}</p><h2>${esc(w.lemma)}</h2><div class="definition-control"><button id="screen-definition" aria-expanded="${definitionOpen}">${definitionOpen ? 'İngilizce açıklamayı kapat' : 'İngilizce açıklamayı aç'}</button>${definitionOpen ? `<p lang="en">${esc(m.definition_en ?? 'Açıklama kaydı yok.')}</p>` : ''}</div>${screeningRevealed ? `<p class="translation">${esc(m.meaning_tr)}</p>` : '<button id="screen-reveal">Anlamını göster</button>'}</div>
    <div class="actions"><button data-screen-result="known" class="primary">Biliyorum</button><button data-screen-result="hard">Emin değilim</button><button data-screen-result="unknown">Bilmiyorum</button><button data-screen-result="skipped">Bu kelimeyi atla</button></div><p class="hint">Bu tarama nesnel sınav puanı değildir; tekrar takvimini veya öğrenme seviyeni değiştirmez.</p>`;
  bind('screen-definition', () => { definitionOpen = !definitionOpen; screening(); });
  bind('screen-reveal', () => { screeningRevealed = true; screening(); });
  bind('screen-end', async () => { await progress.endScreening(); screeningRevealed = false; definitionOpen = false; screening(); }, true);
  for (const button of $('view').querySelectorAll('[data-screen-result]')) {
    button.dataset.write = ''; button.dataset.action = `screen-${button.dataset.screenResult}`;
    button.onclick = () => action(async () => {
      await progress.recordScreening(m.id, state.index, button.dataset.screenResult);
      screeningRevealed = false; definitionOpen = false; screening();
    }, button.dataset.action, true);
  }
}
function help() {
  $('view').innerHTML = page('Ne yapmak istiyorsun?', 'Kısa yollar çevrimdışı çalışır. Açık oturumun ve ayarların korunur.') +
    `<div class="grid">${tile('help-continue','↗','Bugün çalış','Kalıcı veya Akıllı Çalışma başlat; açık oturuma devam et.')}${tile('help-exam','▤','Sınava hazırlan','Tarihini seç, kelime tekrarlarını planla.')}${tile('help-quick','ϟ','Hızlıca kendini yokla','10 anlamlık Hızlı Test aç.')}${tile('help-find','⌕','Kelime bul ve filtrele','Sözlük, kanıt ve öğrenme durumu filtreleri.')}${tile('help-lists','☆','Favori ve listeler','Kendi anlam listelerini aç.')}${tile('help-screen','◌','Seviyemi yokla','İsteğe bağlı 30 veya 100 kelimelik tarama.')}${tile('help-backup','↓','Yedeğimi indir','Kişisel verini bu cihazdan dışa aktar.')}${tile('help-stats','▥','Gelişimimi gör','Gerçek cevap geçmişini, tekrar yükünü ve oyun kayıtlarını aç.')}</div>
    <section class="panel" aria-labelledby="guide-title"><h2 id="guide-title">Kısa çevrimdışı kullanım rehberi</h2>
      <details><summary>Kurulum ve çevrimdışı hazır olma</summary><p>Uygulamayı güvenilir HTTPS adresinden aç. Android Chrome menüsündeki yükleme seçeneğini veya iPhone Safari paylaş menüsündeki “Ana Ekrana Ekle” seçeneğini kullan. Ayarlar bölümünde “Çevrimdışı hazır” durumunu bekle; ilk tam kurulumdan sonra uçak modunda yeniden açarak dene. Tarayıcı verilerini temizleme.</p></details>
      <details><summary>Günlük çalışma, yöntemler ve tekrar</summary><p>Çalış bölümünden Akıllı Çalışma, kalıcı tekrar veya sınav odaklı çalışma seç. Günlük yeni anlam sınırını Ayarlar'da değiştir; zamanı gelen tekrarlar bu sınırdan düşmez. Altı yöntem: İngilizce → Türkçe kart, Türkçe → İngilizce kart, beş seçenekli çoktan seçmeli test, eş anlam, zıt anlam ve Bağlam İçinde Öğrenme. Eski eşleştirme ve yazma oturumları kaydedildikleri biçimde güvenle kapatılabilir veya karta dönüştürülebilir. Normal uygulamada doğrulanmış eş/zıt ilişki yoktur; güvenli soru veya ilişki bulunmazsa kelime kartı açılır. İngilizce açıklama her yeni soruda kapalıdır ve isteğe bağlı açılır.</p></details>
      <details><summary>Sınav tarihi, filtre ve listeler</summary><p>Çalış bölümünde sınav tarihini ayarla veya değiştir. Tarih geçse de kalıcı tekrarlar kaybolmaz. Sözlükte kelime, sınav türü/yılı, kanıt ve öğrenme durumu filtrelerini kullan; filtrelenmiş anlamlarla çalış. Favorileri ve özel listeleri Listeler bölümünden yönet. İsteğe bağlı seviye taraması tekrar takvimini değiştirmez.</p></details>
      <details><summary>Oyunlar ve istatistikler</summary><p>Oyunlar bölümünde Hızlı Test, Zamana Karşı, Sonsuz Test, Doğru Cevap Serisi ve Zayıf Kelimeler bulunur. Oyun puanı öğrenme seviyesinden ayrıdır. İstatistikler günlük, haftalık ve aylık görünümü bu cihazdaki gerçek cevaplardan hesaplar; sınav puanı veya çıkma olasılığı tahmini değildir.</p></details>
      <details><summary>Yedekleme ve geri yükleme</summary><p>Ayarlar'dan kişisel ilerleme yedeğini düzenli indir ve güvenli bir yerde sakla. Bu yedek ortak kelime veritabanı değildir. Geri yükleme önce dosyayı doğrular, ardından mevcut kişisel geçmişin yerine geçer; onay kutusu gerekir. Açık çalışma varsa önce bitir. Tarayıcı verilerini silmek kurtarma yöntemi değildir.</p></details>
      <details><summary>Hata veya güncelleme olduğunda</summary><p>Bağlantı kesilirse son tam kurulu sürümü çevrimdışı aç. Güncelleme için açık çalışmayı bitir, diğer sekmeleri kapat ve Ayarlar'dan dosyaları denetle. İndirme veya doğrulama başarısızsa tekrar dene; kişisel yedeğini sakla. Sayfa yenilemesinde yazma yetkisi otomatik devralınır; başka sekme açıksa diğer sekmeyi kapatıp “Kaydı yenile ve yazma yetkisini al” düğmesini kullan. Depolama doluysa uygulama verilerini silme; önce kişisel yedeğini indir ve alan aç.</p></details>
    </section><p class="hint">${priorityWarning}</p>`;
  const routes = { 'help-continue': progress.activeSession() ? 'session' : 'study', 'help-exam': 'study',
    'help-quick': 'games', 'help-find': 'dictionary', 'help-lists': 'lists',
    'help-screen': 'screening', 'help-backup': 'settings', 'help-stats': 'stats' };
  for (const [id, route] of Object.entries(routes)) bind(id, () => go(route));
}
function stats() {
  const s = progress.statistics(), a = analyseProgress(words, progress.analysisData());
  const series = { day: a.daily, week: a.weekly, month: a.monthly }[statsPeriod];
  const peak = Math.max(1, ...series.map(row => row.answers));
  const chart = series.map(row => `<div class="chart-row"><span>${esc(row.key)}</span><progress value="${row.answers}" max="${peak}" aria-label="${esc(row.key)}: ${row.answers} cevap"></progress><strong>${row.answers}</strong><small>${row.newMeanings} yeni${row.activeMs ? ` · ${Math.round(row.activeMs / 60000)} dk` : ''}</small></div>`).join('');
  const methodRows = a.methods.map(row => {
    const sample = row.correct + row.incorrect;
    const accuracy = sample ? `%${Math.round(100 * row.correct / sample)}` : 'Nesnel soru yok';
    return `<div class="level-row"><span>${esc(methodNames[row.method] ?? row.method)}</span><span>${accuracy} · ${sample} nesnel · ${row.selfReports} öz · ${row.skipped} atlama${sample > 0 && sample < 10 ? ' · az veri' : ''}</span></div>`;
  }).join('') || '<p class="muted">Henüz yöntem kaydı yok.</p>';
  const weak = a.weak.map(row => {
    const m = words.getMeaning(row.meaning_id), w = m && words.getWord(m.word_id);
    return m && w ? `<li>${esc(w.lemma)} · ${esc(m.meaning_tr)} — ${row.incorrect_count} yanlış, ${row.lapse_count} tekrar düşüşü</li>` : '';
  }).join('') || '<li>Henüz zayıf anlam kaydı yok.</li>';
  const confused = a.confusion.map(row => {
    const target = words.getMeaning(row.target_meaning_id), other = words.getMeaning(row.selected_meaning_id);
    return target && other ? `<li>${esc(words.getWord(target.word_id)?.lemma)} → ${esc(words.getWord(other.word_id)?.lemma)}: ${row.wrong_count} karışma</li>` : '';
  }).join('') || '<li>Henüz karıştırılan seçenek kaydı yok.</li>';
  $('view').innerHTML = page('İlerlediğin yolu gör.', 'Grafikler bu cihazdaki gerçek cevaplardan hesaplanır; geçmiş seviyeler uydurulmaz.') + metrics(s) +
    `<div class="grid"><section class="panel"><h2>Öğrenilen kelime ve anlam</h2><p><strong>${a.masteredWords}</strong> / ${a.totalWords} kelime</p><p><strong>${a.masteredMeanings}</strong> / ${a.totalMeanings} anlam</p><p class="fine">Bir kelime, etkin hedef anlamlarının tamamı kalıcı öğrenilmişse sayılır. Bilinen/pekiştirilen ${a.known} anlam ayrı gösterilir.</p></section>
    <section class="panel"><h2>Günlük seri ve rozetler</h2><p><strong>${a.streak.current}</strong> gün güncel seri · en iyi ${a.streak.best} gün</p><p>${a.badges.map(b => `${b.earned ? '●' : '○'} ${b.label}`).join(' · ')}</p><p class="fine">Rozetler gerçek öğrenilmiş kelime veya oyun serisi eşiğine bağlıdır; yalnız soru sayısı rozet kazandırmaz.</p></section>
    <section class="panel"><h2>Çalışma süresi</h2><p><strong>${a.timedAnswers ? `${Math.round(a.activeMs / 60000)} dakika` : 'Ölçülmüş süre yok'}</strong></p><p class="fine">${a.timedAnswers} cevap, duraklatma veya bitiş süresi kaydı. ${a.undatedActiveMs ? `${Math.round(a.undatedActiveMs / 1000)} saniyelik eski oyun süresinin günü bilinmiyor; grafiklere dağıtılmadı. ` : ''}Eski sıfır süreli kayıtlar çalışılmadı anlamına gelmez; arka plan ve boşta kalma sayılmaz.</p></section>
    <section class="panel"><h2>Tekrar yükü</h2><p>${a.due} vadesi gelmiş · ${a.nextWeek} sonraki 7 günde</p><p class="fine">Sonraki hafta takvimi mevcut kayıtların anlık görünümüdür; geçmişe taşınmaz.</p></section></div>
    <section class="panel"><h2>Bugünkü anlam düzeyleri</h2>${statuses.map((key, index) => `<div class="level-row"><span>${levels[index]}</span><strong>${key === 'new' ? a.totalMeanings - Object.entries(s.levels).filter(([name]) => name !== 'new').reduce((sum, [, count]) => sum + count, 0) : s.levels[key] ?? 0}</strong></div>`).join('')}<p class="fine">Bunlar yalnız bugünkü durumdur; tarihsel grafiğe kopyalanmaz.</p></section>
    <section class="panel"><h2>Günlük, haftalık ve aylık gelişim</h2><label for="stats-period">Dönem</label><select id="stats-period"><option value="day">Son 14 gün</option><option value="week">Son 8 hafta</option><option value="month">Son 12 ay</option></select>${a.historyCount ? `<div class="history-chart">${chart}</div>` : '<p class="muted">Henüz gerçek cevap geçmişi yok; grafik oluşmadı.</p>'}<p class="fine">Çubuklar cevap kayıtlarıdır; yanlarındaki yeni sayı ilk gerçek, atlanmamış cevabı gösterir. Geçmişteki öğrenilmiş seviye için yeterli günlük snapshot yok; bugünkü durumu eski tarihlere kopyalamıyoruz.</p></section>
    <section class="panel"><h2>Yöntem bazlı sonuçlar</h2>${methodRows}<p class="fine">Nesnel doğru/yanlış, kart öz değerlendirmesi ve atlama ayrı tutulur.</p></section>
    <div class="grid"><section class="panel"><h2>Zayıf ve karıştırılan anlamlar</h2><h3>Yanlış ve tekrar düşüşü</h3><ul>${weak}</ul><h3>Yanlış seçilen seçenekler</h3><ul>${confused}</ul><p class="fine">Önceden başarılı olup vadesinde başarısız olunan kayıt: ${a.forgetting}. Bu sayı yalnız tarihli kanıtı olan olaylardan çıkarılır.</p></section>
    <section class="panel"><h2>Sınava hazırlık kapsamı</h2><p><strong>${a.known}</strong> / ${a.totalMeanings} etkin anlam bilinen veya pekiştiriliyor.</p><p>${a.observedStudiedWords} / ${a.observedWords} sınav gözlemi bulunan kelimede en az bir bilinen/pekiştirilen anlam var.</p><p class="fine">Sınav gözlemi kelime düzeyindedir; belirli anlamın sınavda çıktığı iddia edilmez. Bu oranlar sınav başarısı, puan veya çıkma olasılığı tahmini değildir. CEFR ve kalibre önem puanı eksikse bilinmiyor kalır.</p><h3>Oyun geçmişi</h3><p>${a.gameRecords.length} tamamlanmış oyun; oyun puanı öğrenme puanı değildir.</p></section></div>
    ${a.versions.length > 1 || a.versions.some(v => v !== words.info.content_version) ? '<p class="hint">İçerik sürümü geçmişte değişmiş; dönemler farklı hedef havuzları içeriyor olabilir.</p>' : ''}<p class="hint">${priorityWarning}</p>`;
  $('stats-period').value = statsPeriod;
  $('stats-period').onchange = () => { statsPeriod = $('stats-period').value; stats(); };
}
function settings() {
  $('view').innerHTML = page('Sana göre, bu cihazda.', 'Ayarlar ve kişisel veri güvenliği') + `<div class="settings-grid"><section class="panel"><h2>Görünüm</h2><label for="theme">Tema</label><select id="theme"><option value="system">Sistem tercihi</option><option value="light">Açık</option><option value="dark">Koyu</option></select></section><section class="panel"><h2>Kişisel ilerlemen</h2><p class="muted">Hesap ve bulut eşitlemesi yok. Tarayıcı verileri silinirse ilerleme kaybolabilir; düzenli yedek indir.</p><div class="actions"><button id="backup" class="primary">Yedeği indir</button><button id="persist">Kalıcı depolama iste</button></div><label for="restore-file">Kişisel yedeği seç (en çok 48 MB)</label><input id="restore-file" type="file" accept=".json,application/json"><button id="restore" class="danger">Yedeği doğrula ve geri yükle</button><p class="fine">Geri yükleme birleştirmez; mevcut geçmişin yerine geçer. Önceki kayıtlar cihazda kurtarma kopyası olarak korunur.</p></section><section class="panel"><h2>Çevrimdışı kullanım</h2><p id="offline-detail">${esc(offlineText)}</p><div class="actions"><button id="update">Dosyaları ve güncellemeyi denetle</button><button id="apply-update">Hazır güncellemeyi uygula</button></div><p class="fine">Güncellemek için açık çalışmayı bitir ve diğer uygulama sekmelerini kapat. Başarısız indirme önceki çalışan sürümü değiştirmez.</p><details><summary>Telefona kurulum</summary><p>Güvenilir HTTPS bağlantısında Android Chrome menüsünden yükle; iPhone Safari paylaş menüsünden Ana Ekrana Ekle. Kurulu simgeden aç, “Çevrimdışı hazır” yazısını bekle ve uçak modunda dene.</p></details></section><section class="panel"><h2>İçerik hakkında</h2><p>İçerik sayısı denetleniyor. <strong>production_candidate</strong>: yerel geliştirme ve deneme içeriği. Araştırma soru adayları etkin değildir.</p><p class="fine">İçerik sürümü: ${esc(words.info.content_version)} · Yerel uygulama · Kişisel kayıt sürümü: ${progress.state.revision}</p></section></div>`;
  const contentPanel = $('view').querySelector('.settings-grid > section:last-child');
  const dynamicInfo = document.createElement('p'); dynamicInfo.id = 'dynamic-learning-info'; dynamicInfo.className = 'fine';
  const priorityInfo = document.createElement('p'); priorityInfo.id = 'priority-info'; priorityInfo.className = 'fine';
  contentPanel.querySelector('p').after(dynamicInfo, priorityInfo);
  const counts = words.counts();
  const countText = Number.isSafeInteger(counts?.words) && Number.isSafeInteger(counts?.meanings)
    ? `${counts.words.toLocaleString('tr-TR')} kelime, ${counts.meanings.toLocaleString('tr-TR')} anlam.`
    : 'Kelime ve anlam sayısı doğrulanamadı.';
  contentPanel.querySelector('p').innerHTML = `${countText} <strong>production_candidate</strong>: yerel geliştirme ve deneme içeriği. 235 doğrulanmamış araştırma soru adayı etkin değildir.`;
  contentPanel.querySelector('#dynamic-learning-info').textContent = 'Dinamik öğrenme soruları etkin anlamlardan oluşturulur. Araştırma soru adayları kullanılmaz. İnsan tarafından doğrulanmış YDS soruları değildir.';
  contentPanel.querySelector('#priority-info').textContent = priorityWarning;
  const quotaPanel = document.createElement('section'); quotaPanel.className = 'panel';
  quotaPanel.innerHTML = '<h2>Günlük çalışma kotası</h2><label for="daily-new-limit">Yeni anlam üst sınırı</label><select id="daily-new-limit"><option value="0">Bugün yeni anlam yok</option><option value="10">10</option><option value="20">20</option><option value="30">30</option><option value="50">50</option></select><p class="fine">Zamanı gelen kalıcı tekrarlar bu sınırdan etkilenmez. Sınavın son günlerinde yeni hedef otomatik düşer.</p>';
  contentPanel.before(quotaPanel);
  const quota = $('daily-new-limit'); quota.value = String(progress.setting('dailyNewLimit', 30));
  quota.dataset.action = 'daily-new-limit'; quota.dataset.write = '';
  quota.onchange = () => action(async () => { await progress.setSetting('dailyNewLimit', Number(quota.value)); message('Günlük yeni anlam sınırı kaydedildi.'); }, 'daily-new-limit', true);
  $('theme').value = progress.setting('theme', 'system'); $('theme').disabled = !progress.state.writer;
  $('theme').dataset.action = 'theme'; $('theme').dataset.write = '';
  $('theme').onchange = () => action(async () => { await progress.setSetting('theme', $('theme').value); theme(); }, 'theme', true);
  bind('backup', async () => {
    const text = await progress.exportBackup(); const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = `yds-progress-${localDate(Date.now())}.json`; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000); message('Yedek dosyası indirilmeye hazırlandı. Dosyalar/İndirilenler konumunu kontrol et.');
  });
  bind('restore', async () => {
    const f = $('restore-file').files[0]; if (!f || f.size > 48 * 1024 * 1024) throw new Error('En çok 48 MB olan kişisel JSON yedeğini seçin.');
    if (!$('restore-confirm').checked) throw new Error('Mevcut geçmişin seçilen yedekle değiştirilmesini onay kutusuyla açıkça onaylayın.');
    let text;
    try { text = await f.text(); } catch { throw new Error('Yedek dosyası okunamadı. İndirme tamamlanınca dosyayı yeniden seçip deneyin. Mevcut geçmiş korunuyor.'); }
    await progress.restoreBackup(text); feedback = null; pendingEvent = null; theme(); render(); message('Yedek doğrulandı ve kalıcı olarak geri yüklendi. Önceki durum korundu.');
  }, true);
  const consent = document.createElement('label'); consent.className = 'check-line';
  const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.id = 'restore-confirm';
  consent.append(checkbox, document.createTextNode('Mevcut geçmişin seçilen yedekle değiştirilmesini onaylıyorum.'));
  $('restore').before(consent);
  $('restore-file').onchange = () => { checkbox.checked = false; };
  bind('persist', async () => { const ok = await navigator.storage?.persist?.(); message(ok ? 'Tarayıcı kalıcı depolama isteğini kabul etti. Yedek almaya devam et.' : 'Kalıcı depolama garantisi verilemedi. Düzenli yedek al.'); });
  bind('update', async () => { await pwa.check(); message('Dosya denetimi tamamlandı. Çevrimdışı durumunu kontrol et.'); });
  bind('apply-update', async () => { if (progress.activeSession()) throw new Error('Önce açık çalışmayı bitirin.'); await pwa.apply(SQL, progress); }, true);
}
function render() {
  if (!progress) return;
  const route = location.hash.slice(1) || 'home';
  document.body.classList.toggle('session-active', route === 'session');
  for (const a of document.querySelectorAll('[data-page]')) a.setAttribute('aria-current', a.dataset.page === route || route.startsWith('word/') && a.dataset.page === 'dictionary' || route === 'session' && a.dataset.page === 'study' ? 'page' : 'false');
  if (route.startsWith('word/') && /^\d+$/.test(route.slice(5))) detail(Number(route.slice(5)));
  else ({ home, study, games, dictionary, lists, screening, help, stats, settings, session: sessionView }[route] ?? home)();
  writer();
}
$('settings').onclick = () => go('settings');
if ($('help')) $('help').onclick = () => go('help');
addEventListener('hashchange', () => {
  if (location.hash !== '#session') pauseClock();
  render(); $('view').focus({ preventScroll: true }); scrollTo(0, 0);
});
addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
document.addEventListener('visibilitychange', () => {
  if (!gameClock) return;
  if (document.hidden) pauseClock();
  else if (location.hash === '#session') gameClock.startedAt = performance.now();
});
setInterval(() => {
  if (document.hidden || !progress) return;
  const session = progress.activeSession(), game = session?.plan.game;
  if (!game) return;
  const label = $('game-timer');
  if (label) {
    const remaining = Math.max(0, Math.ceil((60000 - game.activeMs - elapsedClock()) / 1000));
    const elapsed = Math.floor((game.activeMs + elapsedClock()) / 1000);
    const compact = Boolean(label.closest('.feedback-card'));
    label.textContent = game.type === 'timed'
      ? compact ? `Kalan ${remaining} sn` : `Kalan aktif süre: ${remaining} saniye. Arka planda durur.`
      : compact ? `Süre ${elapsed} sn` : `Aktif süre: ${elapsed} saniye.`;
    if (compact) label.setAttribute('aria-label', game.type === 'timed'
      ? `Kalan aktif süre ${remaining} saniye; arka planda durur.` : `Aktif süre ${elapsed} saniye.`);
  }
  if (game.type === 'timed' && game.activeMs + elapsedClock() >= 60000 && !actions.writing && !finishingGame)
    action(finishGame, 'game-timeout', true);
}, 250);
addEventListener('pagehide', () => {
  pauseClock();
  if (writerRetryTimer) { clearInterval(writerRetryTimer); writerRetryTimer = null; }
  if (progress?.state.writer) {
    try {
      writerChannel?.postMessage({
        type: 'WRITER_RELEASED',
        senderTabId: tabId,
        timestamp: Date.now(),
        storage: currentStorageName
      });
    } catch {}
  }
  if (writerChannel) {
    try { writerChannel.close(); } catch {}
    writerChannel = null;
  }
  progress?.close().catch(() => {});
});
async function boot() {
  try {
    SQL = await loadRuntime(); words = await WordsStore.load(SQL);
    const url = new URL(location.href), testStore = url.searchParams.get('testStore');
    if (['localhost', '127.0.0.1'].includes(url.hostname)
      && testStore?.startsWith('yds-a4-test-') && url.searchParams.get('a7AiLocal') === '1') {
      const pilot = await fetchLocal(new URL('../data/a7-ai-local-relations.json', import.meta.url), 'json');
      await activateLocalAiRelations(words, pilot);
    }
    const name = testStore?.startsWith('yds-a4-test-') ? testStore : 'yds-a3-progress';
    const allowRetiredFixtures = Boolean(testStore?.startsWith('yds-a4-test-') && url.searchParams.get('allowRetiredFixtures') === '1');
    initWriterCoordination(name);
    progress = await ProgressStore.open(SQL, await SnapshotStore.open(name), words, { onState: writer, allowRetiredFixtures });
    if (progress.activeSession()?.plan.method === 'choice') await words.prepareQuestions();
    theme(); render();
    pwa = new PwaManager(text => { offlineText = text; $('offline-status').textContent = text; if ($('offline-detail')) $('offline-detail').textContent = text; });
    if (testStore?.startsWith('yds-a4-test-')) globalThis.ydsApp = {
      ready: true, SQL, words, progress, pwa, render,
      writerCoordination: {
        get channelName() { return `yds_writer_${currentStorageName}`; },
        get liveConflictingTab() { return liveConflictingTab; },
        set liveConflictingTab(v) { liveConflictingTab = Boolean(v); },
        get acquiringInProgress() { return acquiringInProgress; },
        get writerRetryActive() { return Boolean(writerRetryTimer); },
        get lastPingId() { return lastPingId; },
        get lastConflictTimestamp() { return lastConflictTimestamp; },
        get isWriter() { return Boolean(progress?.state?.writer); },
        get revision() { return progress?.state?.revision ?? 0; },
        sendPing,
        tabId
      }
    };
    await pwa.start();
  } catch (error) {
    message(`${error.message} (${error.code ?? 'HATA'})`, true);
    $('view').innerHTML = page('Verilerin korunuyor.') + '<div class="panel error-panel"><p>Açılış tamamlanamadı. Mevcut kayıtlar silinmedi veya sıfırlanmadı.</p><button id="reload">Yeniden dene</button><p class="hint">Yerel uygulama paketini hazırladığından ve HTTPS/localhost kullandığından emin ol. Sorun sürerse hata koduyla teknik destek iste.</p></div>';
    $('reload').onclick = () => location.reload();
    globalThis.ydsApp = { ready: false, error: error.message };
  }
}
boot();
