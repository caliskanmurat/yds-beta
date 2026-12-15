import { AppError, checkDatabase, fetchLocal, metadata, positiveId, putMetadata, requireValue, rows, sha256 } from './core.js';
import { checkContentCompatibility } from './content-compatibility.js';
import { schedule, validExamDate } from './learning.js';
import { matchingForMeaning, validateDynamic } from './questions.js';
import { contextCard, relationshipCard, typedKinds, typedResult, validateCloze, validateTyped } from './a7-exercises.js';
import { gameAnswer, validGame } from './a9-game.js';

const modes = ['permanent', 'exam', 'free', 'quick_test'];
const studyMethods = ['card', 'reverse', 'choice', 'typing', 'synonym', 'antonym', 'cloze', 'matching', 'context', 'smart'];
const schemaUrl = new URL('../schema/progress.sql', import.meta.url);
const isTyped = question => typedKinds.includes(question?.snapshot?.kind);
function questionPayload(question) {
  return isTyped(question)
    ? { snapshot: question.snapshot, typedAnswer: question.typedAnswer ?? null }
    : { snapshot: question.snapshot, selectedOptionId: question.selectedOptionId };
}

function schemaSignature(db) {
  return JSON.stringify(rows(db, "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name"));
}
function stamp(value) {
  requireValue(Number.isSafeInteger(value) && value >= 0, 'INVALID_INPUT', 'Zaman damgası geçersiz.');
  return value;
}
function textId(value) {
  requireValue(typeof value === 'string' && value.length > 0 && value.length <= 200, 'INVALID_INPUT', 'Olay/oturum kimliği geçersiz.');
  return value;
}
function validScreeningState(state) {
  return state && typeof state.contentVersion === 'string'
    && Array.isArray(state.ids) && [30, 100].includes(state.ids.length)
    && state.ids.every(id => Number.isSafeInteger(id) && id > 0)
    && new Set(state.ids).size === state.ids.length
    && Number.isInteger(state.index) && state.index >= 0 && state.index <= state.ids.length
    && Array.isArray(state.observations) && state.observations.length <= state.index
    && state.observations.every((row, index) => row?.meaningId === state.ids[index]
      && ['known', 'hard', 'unknown', 'skipped'].includes(row.result)
      && Number.isSafeInteger(row.observedAt) && row.observedAt >= 0);
}

export class ProgressStore {
  #SQL; #storage; #words; #schema; #signature; #db; #bytes; #envelope;
  #clock; #newId; #owner; #lease = null; #queue = Promise.resolve(); #timer = null; #closed = false; #closing = false; #closePromise;
  #issues = []; #recoveryRequired = false; #onState; #metrics = {}; #heartbeatMs;
  #stateInfo = {}; #heartbeatPending = false; #allowRetiredFixtures = false;

  constructor(SQL, storage, words, schema, { clock = Date.now, newId = () => crypto.randomUUID(), onState = () => {}, heartbeatMs = 5000, allowRetiredFixtures = false } = {}) {
    this.#SQL = SQL; this.#storage = storage; this.#words = words; this.#schema = schema.replace(/\r\n/g, '\n');
    this.#clock = clock; this.#newId = newId; this.#owner = newId(); this.#onState = onState; this.#heartbeatMs = heartbeatMs;
    this.#allowRetiredFixtures = Boolean(allowRetiredFixtures);
    const reference = new SQL.Database();
    try { reference.run(this.#schema); this.#signature = schemaSignature(reference); } finally { reference.close(); }
  }
  static async open(SQL, storage, words, options = {}) {
    let progress;
    try {
      const schema = options.schema ?? await fetchLocal(schemaUrl, 'text');
      progress = new ProgressStore(SQL, storage, words, schema, options);
      await progress.#load();
      if (options.acquire !== false && !progress.#recoveryRequired && !progress.#issues.length) await progress.acquireWriter();
      return progress;
    } catch (error) {
      if (progress) await progress.close(); else storage.close();
      throw error;
    }
  }
  #newDatabase() {
    const db = new this.#SQL.Database();
    db.run(this.#schema);
    putMetadata(db, { schema_version: 2, dataset_id: this.#words.info.dataset_id,
      content_version_seen: this.#words.info.content_version, install_id: this.#newId(), save_revision: 0, last_saved_at: 0 });
    return db;
  }
  async #validateEnvelope(envelope) {
    requireValue(envelope && envelope.bytes instanceof ArrayBuffer && envelope.bytes.byteLength > 0 && envelope.bytes.byteLength <= 128 * 1024 * 1024,
      'SNAPSHOT_CORRUPT', 'Snapshot dosyası eksik veya güvenli boyut sınırının dışında.');
    requireValue(Number.isSafeInteger(envelope.revision) && envelope.revision > 0 && await sha256(envelope.bytes) === envelope.sha256,
      'SNAPSHOT_CORRUPT', 'Snapshot hash veya revision kontrolünden geçemedi.');
    let db;
    try {
      db = new this.#SQL.Database(new Uint8Array(envelope.bytes));
      checkDatabase(db);
      requireValue(schemaSignature(db) === this.#signature, 'SCHEMA_STRUCTURE', 'Kişisel veri şeması beklenen tablo/sütun/kısıtlarla uyuşmuyor.');
      const info = metadata(db);
      requireValue(info.schema_version === '2', 'SCHEMA_VERSION', 'Kişisel metadata şema sürümü desteklenmiyor.');
      requireValue(Number(info.save_revision) === envelope.revision && info.dataset_id === envelope.datasetId
        && info.content_version_seen === envelope.contentVersion && Number(info.last_saved_at) === envelope.savedAt
        && typeof info.install_id === 'string' && info.install_id.length > 0,
      'SNAPSHOT_CORRUPT', 'Snapshot zarfı ve SQLite metadata uyuşmuyor.');
      const compatibility = checkContentCompatibility(db, info, this.#words);
      return { db, compatibility };
    } catch (error) {
      db?.close();
      throw error instanceof AppError ? error : new AppError('SNAPSHOT_CORRUPT', 'Kişisel SQLite dosyası okunamadı.', error);
    }
  }
  async #load() {
    const { current, previous } = await this.#storage.read();
    let loaded;
    let envelope = current;
    this.#recoveryRequired = false;
    if (current) {
      try { loaded = await this.#validateEnvelope(current); }
      catch (error) {
        if (error.code !== 'SNAPSHOT_CORRUPT' || !previous) throw error;
        loaded = await this.#validateEnvelope(previous);
        envelope = previous;
        this.#recoveryRequired = true;
      }
    } else {
      requireValue(!previous, 'SNAPSHOT_CORRUPT', 'Etkin snapshot eksik; mevcut yedek sıfırlanmayacak.');
      loaded = { db: this.#newDatabase(), compatibility: { issues: [], needsUpdate: false } };
    }
    this.#db?.close();
    this.#db = loaded.db;
    this.#stateInfo = metadata(this.#db);
    this.#envelope = envelope;
    this.#bytes = envelope ? new Uint8Array(envelope.bytes.slice(0)) : this.#db.export();
    this.#db.run('PRAGMA foreign_keys=ON');
    this.#issues = loaded.compatibility.issues;
    this.#emit();
  }
  #emit() { try { this.#onState(this.state); } catch { /* Görünüm hatası kalıcı kayıt sonucunu değiştirmez. */ } }
  get state() {
    const info = this.#stateInfo;
    return { writer: Boolean(this.#lease) && !this.#recoveryRequired && !this.#issues.length, revision: Number(info.save_revision ?? 0),
      savedAt: Number(info.last_saved_at ?? 0), datasetId: info.dataset_id, contentVersion: info.content_version_seen,
      schemaVersion: Number(info.schema_version), recoveryRequired: this.#recoveryRequired, issues: structuredClone(this.#issues),
      snapshotBytes: this.#bytes?.byteLength ?? 0, metrics: { ...this.#metrics } };
  }
  get storageName() {
    return this.#storage?.name ?? 'snapshots';
  }
  #enqueue(operation) {
    if (this.#closing || this.#closed) return Promise.reject(new AppError('CLOSED', 'Kişisel veri bağlantısı kapanıyor veya kapalı.'));
    const result = this.#queue.then(() => { requireValue(!this.#closed, 'CLOSED', 'Kişisel veri bağlantısı kapalı.'); return operation(); });
    this.#queue = result.catch(() => {});
    return result;
  }
  acquireWriter() {
    return this.#enqueue(async () => {
      requireValue(!this.#recoveryRequired && !this.#issues.length, 'RECOVERY_REQUIRED', 'Kimlik veya snapshot kurtarması gerekiyor; yazım kapalı.');
      const lease = await this.#storage.acquire(this.#owner);
      if (!lease) { this.#lease = null; this.#emit(); return false; }
      this.#lease = lease;
      try {
        await this.#load();
        requireValue(!this.#recoveryRequired && !this.#issues.length, 'RECOVERY_REQUIRED', 'Yeni snapshot inceleme gerektiriyor; yazım kapalı.');
        if (!this.#envelope) await this.#save(() => ({}));
        else if (metadata(this.#db).content_version_seen !== this.#words.info.content_version) {
          await this.#save(db => { putMetadata(db, { content_version_seen: this.#words.info.content_version }); return {}; }, 'migration');
        }
        this.#startHeartbeat();
        this.#emit();
        return true;
      } catch (error) {
        await this.#storage.release(this.#lease).catch(() => {});
        this.#lease = null; this.#emit(); throw error;
      }
    });
  }
  #startHeartbeat() {
    clearInterval(this.#timer);
    if (!this.#heartbeatMs) return;
    this.#timer = setInterval(() => {
      if (this.#heartbeatPending || !this.#lease) return;
      this.#heartbeatPending = true;
      this.#enqueue(async () => {
        if (!this.#lease) return;
        try { this.#lease = await this.#storage.renew(this.#lease); }
        catch { this.#lease = null; clearInterval(this.#timer); this.#emit(); }
      }).catch(() => {}).finally(() => { this.#heartbeatPending = false; });
    }, this.#heartbeatMs);
  }
  async #save(change, recoveryReason = null) {
    requireValue(this.state.writer, 'READ_ONLY', 'Bu sekme salt okunur. Yenileyip yazıcı yetkisini alın.');
    const revision = this.state.revision;
    const candidate = new this.#SQL.Database(this.#bytes);
    let recoveryKey = null;
    try {
      candidate.run('PRAGMA foreign_keys=ON');
      candidate.run('BEGIN');
      const result = change(candidate);
      if (result?.duplicate) { candidate.run('ROLLBACK'); return { ...result, revision }; }
      const savedAt = stamp(this.#clock());
      if (recoveryReason && this.#envelope) {
        const id = this.#newId();
        recoveryKey = `recovery:${id}`;
        candidate.run('INSERT INTO recovery_snapshots(id,created_at,reason,schema_version,content_version,sha256,storage_key,status) VALUES(?,?,?,?,?,?,?,?)',
          [id, savedAt, recoveryReason, 2, this.#envelope.contentVersion, this.#envelope.sha256, recoveryKey, 'available']);
      }
      putMetadata(candidate, { save_revision: revision + 1, last_saved_at: savedAt });
      checkDatabase(candidate);
      candidate.run('COMMIT');
      const exportStart = performance.now();
      const bytes = candidate.export();
      const exportMs = performance.now() - exportStart;
      candidate.run('PRAGMA foreign_keys=ON');
      const info = metadata(candidate);
      const snapshot = { revision: revision + 1, datasetId: info.dataset_id, contentVersion: info.content_version_seen,
        savedAt, sha256: await sha256(bytes), bytes: bytes.slice().buffer };
      const saveStart = performance.now();
      await this.#storage.save(snapshot, revision, this.#lease, recoveryKey);
      const saveMs = performance.now() - saveStart;
      // Bellekteki etkin bağlantı da ancak IndexedDB complete sonrasında değiştirilir.
      this.#db.close(); this.#db = candidate; this.#bytes = bytes; this.#envelope = snapshot;
      this.#stateInfo = info;
      this.#metrics = { exportMs, indexedDbMs: saveMs, snapshotBytes: bytes.byteLength };
      this.#emit();
      return { ...result, revision: revision + 1, savedAt };
    } catch (error) {
      candidate.close();
      if (['REVISION_CONFLICT', 'WRITER_LOST'].includes(error.code)) { this.#lease = null; this.#emit(); }
      throw error;
    } finally {
      if (candidate !== this.#db) { try { candidate.close(); } catch { /* Zaten kapanmış olabilir. */ } }
    }
  }
  createSession(mode = 'permanent', id = this.#newId(), plan = null) {
    return this.#enqueue(() => this.#save(db => {
      requireValue(modes.includes(mode), 'INVALID_INPUT', 'Çalışma modu geçersiz.');
      textId(id);
      const now = stamp(this.#clock());
      if (plan) {
        requireValue(studyMethods.includes(plan.method) && Array.isArray(plan.ids) && plan.ids.length > 0 && plan.ids.length <= 100
          && new Set(plan.ids).size === plan.ids.length, 'INVALID_INPUT', 'Çalışma planı geçersiz.');
        requireValue(plan.method !== 'matching' || (this.#allowRetiredFixtures && Boolean(plan.allowRetired)), 'METHOD_RETIRED', 'Eşleştirme yöntemi kullanımdan kaldırılmıştır.');
        for (const id of plan.ids) requireValue(this.#words.getMeaning(positiveId(id))?.active, 'CONTENT_ID', 'Plan anlamı aktif değil.');
        if (plan.game) requireValue(mode === 'quick_test' && plan.method === 'choice' && validGame(plan.game)
          && (plan.game.type !== 'mixed' || (this.#allowRetiredFixtures && Boolean(plan.allowRetired)))
          && !plan.game.correct && !plan.game.incorrect && !plan.game.skipped && !plan.game.activeMs,
        'INVALID_INPUT', 'Oyun planı geçersiz.');
        if (plan.matchingSnapshot) {
          const groupSize = plan.matchingSnapshot.kind === 'a7-matching-v3' ? 5
            : plan.matchingSnapshot.kind === 'a7-matching-v2' ? 4 : 0;
          requireValue(groupSize && (plan.method === 'matching' && plan.ids.length === groupSize
            || plan.game?.type === 'mixed' && plan.method === 'choice' && plan.ids.length >= groupSize)
            && plan.ids[0] === plan.matchingSnapshot.question.meaning_id
            && (plan.game?.type === 'mixed' ? plan.ids.slice(0, groupSize) : plan.ids)
              .every(meaningId => plan.matchingSnapshot.options.some(x => x.meaning_id === meaningId)),
          'QUESTION_MISMATCH', 'Eşleştirme grubu ve çalışma planı uyuşmuyor.');
          for (const meaningId of plan.game?.type === 'mixed' ? plan.ids.slice(0, groupSize) : plan.ids)
            matchingForMeaning(this.#words, plan.matchingSnapshot, meaningId);
        }
        requireValue(mode !== 'exam' || validExamDate(plan.examDate, now), 'INVALID_INPUT', 'Sınav tarihi bugün veya gelecekte olmalı.');
        requireValue(!this.activeSession(), 'SESSION_ACTIVE', 'Önce açık çalışmayı bitirin.');
      }
      db.run('INSERT INTO study_sessions(id,mode,method,start_at,status,session_state_json) VALUES(?,?,?,?,?,?)',
        [id, mode, plan?.method ?? 'technical_test', now, 'active', JSON.stringify(plan ? { ...plan, index: 0, shownAt: now, contentVersion: this.#words.info.content_version } : {})]);
      return { sessionId: id };
    }));
  }
  #ensureMeaning(db, meaningId) {
    const meaning = this.#words.getMeaning(positiveId(meaningId));
    requireValue(meaning?.active && this.#words.getWord(meaning.word_id)?.active, 'CONTENT_ID', 'Aktif içerikte bu anlam bulunamadı.');
    db.run('INSERT INTO word_progress(meaning_id,word_id,first_seen) VALUES(?,?,?) ON CONFLICT(meaning_id) DO NOTHING', [meaningId, meaning.word_id, stamp(this.#clock())]);
    return meaning;
  }
  recordAnswer(event) {
    const input = structuredClone(event);
    return this.#enqueue(async () => {
      const questionJson = input.question ? JSON.stringify(input.question.snapshot) : null;
      const questionHash = questionJson ? await sha256(new TextEncoder().encode(questionJson)) : null;
      return this.#save(db => {
      const { eventId, sessionId, meaningId, result, reviewedAt, durationMs = 0 } = input;
      textId(eventId); textId(sessionId); positiveId(meaningId); stamp(reviewedAt); stamp(durationMs);
      requireValue(['correct', 'incorrect', 'skipped', 'known', 'hard', 'unknown'].includes(result), 'INVALID_INPUT', 'Cevap değerlendirmesi geçersiz.');
      const existing = rows(db, 'SELECT * FROM review_history WHERE id=?', [eventId])[0];
      if (existing) {
        requireValue(existing.session_id === sessionId && existing.meaning_id === meaningId && existing.result === result
          && existing.reviewed_at === reviewedAt && existing.duration_ms === durationMs, 'EVENT_CONFLICT', 'Aynı cevap kimliği farklı içerikle tekrar kullanılamaz.');
        const oldQuestion = existing.question_history_id ? rows(db, 'SELECT * FROM question_history WHERE id=?', [existing.question_history_id])[0] : null;
        requireValue(Boolean(oldQuestion) === Boolean(input.question) && (!oldQuestion || (oldQuestion.question_fingerprint === questionHash
          && oldQuestion.shown_at === input.question.shownAt
          && oldQuestion.question_payload_json === JSON.stringify(questionPayload(input.question)))),
        'EVENT_CONFLICT', 'Aynı cevap kimliği başka soru sürümü veya seçenekle kullanılamaz.');
        return { duplicate: true, eventId };
      }
      const session = rows(db, 'SELECT * FROM study_sessions WHERE id=?', [sessionId])[0];
      requireValue(session?.status === 'active' && reviewedAt >= session.start_at, 'SESSION_INVALID', 'Aktif oturum veya cevap zamanı geçersiz.');
      const plan = JSON.parse(session.session_state_json);
      const learning = session.method !== 'technical_test';
      const kind = input.question?.snapshot?.kind;
      const method = !learning ? 'technical_test' : input.question
        ? kind === 'a7-typing-v1' ? 'typing_tr_en' : ['a7-cloze-v1', 'a7-cloze-choice-v1'].includes(kind) ? 'cloze'
          : ['a7-matching-v1', 'a7-matching-v2', 'a7-matching-v3'].includes(kind) ? 'word_matching' : 'meaning_en_tr'
        : input.presentedMethod ?? (session.method === 'reverse' ? 'card_tr_en' : 'card_en_tr');
      if (learning) {
        requireValue(plan.contentVersion === this.#words.info.content_version && plan.ids?.[plan.index] === meaningId
          && eventId === `${sessionId}:${plan.index}` && reviewedAt >= plan.shownAt, 'SESSION_INVALID', 'Çalışma sırası veya içerik sürümü değişti.');
        requireValue(input.question ? ['correct', 'incorrect', 'skipped'].includes(result) : ['known', 'hard', 'unknown', 'skipped'].includes(result),
          'INVALID_INPUT', 'Kart öz değerlendirmesi ve nesnel soru sonucu ayrı tutulur.');
        if (input.question) {
          requireValue((['choice', 'smart'].includes(session.method) && (kind == null || ['dynamic-learning-v2', 'dynamic-learning-v3'].includes(kind)))
            || (session.method === 'choice' && plan.game?.type === 'mixed' && ['a7-matching-v2', 'a7-matching-v3'].includes(kind))
            || (session.method === 'matching' && ['a7-matching-v1', 'a7-matching-v2', 'a7-matching-v3'].includes(kind))
            || (session.method === 'typing' && kind === 'a7-typing-v1')
            || (session.method === 'cloze' && ['a7-cloze-v1', 'a7-cloze-choice-v1'].includes(kind)),
          'QUESTION_MISMATCH', 'Gösterilen soru seçilen öğrenme yöntemine ait değil.');
          if (['a7-matching-v2', 'a7-matching-v3'].includes(kind)) requireValue(plan.matchingSnapshot
            && JSON.stringify(input.question.snapshot) === JSON.stringify(matchingForMeaning(this.#words, plan.matchingSnapshot, meaningId)),
          'QUESTION_MISMATCH', 'Eşleştirme grubu değişti.');
        } else {
          requireValue(method === 'card_en_tr' || ['reverse', 'smart'].includes(session.method) && method === 'card_tr_en'
            || ['context', 'smart'].includes(session.method) && method === 'context_learning' && Boolean(contextCard(this.#words, meaningId, this.contextReviewCount(meaningId)))
            || session.method === 'synonym' && method === 'relation_synonym' && Boolean(relationshipCard(this.#words, meaningId, 'synonym'))
            || session.method === 'antonym' && method === 'relation_antonym' && Boolean(relationshipCard(this.#words, meaningId, 'antonym')),
          'QUESTION_MISMATCH', 'Gösterilen kart seçilen öğrenme yöntemine ait değil.');
        }
      }
      const meaning = this.#ensureMeaning(db, meaningId);
      const previous = rows(db, 'SELECT * FROM word_progress WHERE meaning_id=?', [meaningId])[0];
      let questionId = null;
      if (input.question) {
        const { snapshot, selectedOptionId, shownAt } = input.question;
        stamp(shownAt);
        requireValue(shownAt >= session.start_at && shownAt <= reviewedAt && snapshot?.question?.meaning_id === meaningId,
          'QUESTION_MISMATCH', 'Soru anlamı veya gösterim zamanı uyuşmuyor.');
        if (snapshot.kind === 'a7-cloze-choice-v1') validateCloze(this.#words, snapshot);
        else if (typedKinds.includes(snapshot.kind)) validateTyped(this.#words, snapshot);
        else if (snapshot.kind != null) validateDynamic(this.#words, snapshot);
        else requireValue(JSON.stringify(this.#words.questionSnapshot(snapshot.question.id)) === questionJson,
          'QUESTION_STALE', 'Soru veya içerik sürümü değişti; yeniden gösterilmeli.');
        if (isTyped(input.question)) {
          requireValue(selectedOptionId == null && (result === 'skipped' ? input.question.typedAnswer == null
            : (typedResult(snapshot, input.question.typedAnswer) ? 'correct' : 'incorrect') === result),
          'QUESTION_RESULT', 'Yazılı cevap gösterilen sorunun sonucuyla uyuşmuyor.');
        } else {
          const selected = snapshot.options.find(option => option.id === selectedOptionId);
          requireValue(result === 'skipped' ? selectedOptionId === null : selected && (selected.is_correct ? 'correct' : 'incorrect') === result,
            'QUESTION_RESULT', 'Cevap gösterilen seçeneklerin doğruluğuyla uyuşmuyor.');
        }
        questionId = eventId;
        db.run('INSERT INTO question_history(id,session_id,meaning_id,question_type,question_fingerprint,question_payload_json,shown_at,answered_at,answer_result) VALUES(?,?,?,?,?,?,?,?,?)',
          [questionId, sessionId, meaningId, snapshot.question.question_type, questionHash,
            JSON.stringify(questionPayload(input.question)), shownAt, reviewedAt, result]);
      }
      db.run('INSERT INTO review_history(id,meaning_id,word_id,session_id,mode,method,reviewed_at,result,is_correct,duration_ms,content_version) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        [eventId, meaningId, meaning.word_id, sessionId, session.mode, method, reviewedAt, result,
          ['correct', 'incorrect'].includes(result) ? Number(result === 'correct') : null, durationMs, this.#words.info.content_version]);
      if (questionId) db.run('UPDATE review_history SET question_history_id=? WHERE id=?', [questionId, eventId]);
      if (result !== 'skipped') {
        db.run(`UPDATE word_progress SET status=CASE WHEN status='new' THEN 'learning' ELSE status END,
          correct_count=correct_count+?,incorrect_count=incorrect_count+?,review_count=review_count+1,
          consecutive_correct=CASE WHEN ?=1 THEN consecutive_correct+1 ELSE 0 END,last_review=? WHERE meaning_id=?`,
        [Number(result === 'correct'), Number(result === 'incorrect'), Number(['correct', 'known'].includes(result)), reviewedAt, meaningId]);
      }
      if (learning) {
        const history = rows(db, 'SELECT * FROM review_history WHERE meaning_id=? AND id<>? ORDER BY reviewed_at', [meaningId, eventId]);
        const exam = rows(db, 'SELECT * FROM exam_review_schedule WHERE meaning_id=? AND exam_date=?', [meaningId, plan.examDate ?? ''])[0];
        const update = schedule(previous, history, { result, method, mode: session.mode, reviewedAt, sessionId, examDate: plan.examDate }, exam);
        for (const key of ['stage', 'status', 'mastery_score', 'lapse_count', 'interval_days', 'next_review']) {
          if (key in update) db.run(`UPDATE word_progress SET ${key}=? WHERE meaning_id=?`, [update[key], meaningId]);
        }
        if (update.status === 'mastered') this.#unlockMasteryBadges(db, reviewedAt);
        if (update.exam) {
          const e = update.exam;
          db.run('INSERT INTO exam_review_schedule(meaning_id,exam_date,next_review,interval_hours,stage,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(meaning_id) DO UPDATE SET exam_date=excluded.exam_date,next_review=excluded.next_review,interval_hours=excluded.interval_hours,stage=excluded.stage,updated_at=excluded.updated_at',
            [meaningId, e.examDate, e.nextReview, e.intervalHours, e.stage, reviewedAt]);
        }
        if (input.question && !isTyped(input.question) && result === 'incorrect') {
          const selected = input.question.snapshot.options.find(x => x.id === input.question.selectedOptionId).meaning_id;
          if (selected && selected !== meaningId) {
            db.run('UPDATE review_history SET selected_meaning_id=? WHERE id=?', [selected, eventId]);
            db.run('INSERT INTO user_confusions(target_meaning_id,selected_meaning_id,first_seen,last_seen) VALUES(?,?,?,?) ON CONFLICT(target_meaning_id,selected_meaning_id) DO UPDATE SET wrong_count=wrong_count+1,last_seen=excluded.last_seen', [meaningId, selected, reviewedAt, reviewedAt]);
          }
        }
        db.run('UPDATE review_history SET score_before=?,score_after=?,due_before=?,due_after=? WHERE id=?',
          [previous.mastery_score, update.mastery_score ?? previous.mastery_score, previous.next_review, update.next_review ?? previous.next_review, eventId]);
        if (plan.game) {
          requireValue(validGame(plan.game) && (!plan.game.timeLimitMs || plan.game.activeMs + durationMs <= plan.game.timeLimitMs),
            'GAME_TIME', 'Oyun süresi doldu; sonucu kaydetmeden önce oyunu bitirin.');
          plan.game = gameAnswer(plan.game, result, durationMs);
          for (const milestone of [5, 10, 25]) if (plan.game.bestStreak >= milestone)
            db.run('INSERT OR IGNORE INTO achievements(achievement_key,unlocked_at) VALUES(?,?)',
              [`game_streak_${milestone}`, reviewedAt]);
        }
        plan.index += 1; plan.shownAt = reviewedAt;
        const extendable = ['timed', 'endless', 'streak'].includes(plan.game?.type);
        const finished = plan.game?.type === 'streak' && result === 'incorrect'
          || plan.game?.type === 'timed' && plan.game.activeMs >= plan.game.timeLimitMs
          || plan.index >= plan.ids.length && !extendable;
        db.run('UPDATE study_sessions SET session_state_json=?,status=?,end_at=?,active_duration_ms=? WHERE id=?',
          [JSON.stringify(plan), finished ? 'completed' : 'active', finished ? reviewedAt : null,
            plan.game ? plan.game.activeMs : session.active_duration_ms + durationMs, sessionId]);
        if (finished && plan.game) this.#insertGameRecord(db, sessionId, plan.game, reviewedAt);
      }
      return { duplicate: false, eventId };
      });
    });
  }
  #unlockMasteryBadges(db, reviewedAt) {
    const mastered = new Set(rows(db, "SELECT meaning_id FROM word_progress WHERE status='mastered' AND archived=0")
      .map(row => row.meaning_id));
    const words = new Map();
    for (const row of this.#words.filterData().meanings) {
      if (!words.has(row.word_id)) words.set(row.word_id, []);
      words.get(row.word_id).push(row.id);
    }
    const total = [...words.values()].filter(ids => ids.every(id => mastered.has(id))).length;
    for (const target of [100, 500, 1000]) if (total >= target)
      db.run('INSERT OR IGNORE INTO achievements(achievement_key,unlocked_at) VALUES(?,?)',
        [`mastered_words_${target}`, reviewedAt]);
  }
  analysisData() {
    return {
      progressRows: rows(this.#db, 'SELECT meaning_id,word_id,status,archived,correct_count,incorrect_count,review_count,lapse_count,last_review,next_review FROM word_progress'),
      history: rows(this.#db, `SELECT id,meaning_id,word_id,session_id,mode,method,reviewed_at,result,duration_ms,
        content_version,due_before,due_after,selected_meaning_id FROM review_history ORDER BY reviewed_at,id`),
      sessions: rows(this.#db, 'SELECT id,mode,start_at,end_at,active_duration_ms,status,session_state_json FROM study_sessions'),
      confusions: rows(this.#db, 'SELECT * FROM user_confusions'),
      gameRecords: this.gameRecords(),
      achievements: rows(this.#db, 'SELECT * FROM achievements ORDER BY unlocked_at')
    };
  }
  #insertGameRecord(db, sessionId, game, endedAt) {
    requireValue(validGame(game), 'GAME_INVALID', 'Oyun durumu geçersiz.');
    db.run(`INSERT OR IGNORE INTO game_records(id,session_id,game_type,score,best_streak,
      correct_count,incorrect_count,duration_ms,ended_at) VALUES(?,?,?,?,?,?,?,?,?)`,
    [`game:${sessionId}`, sessionId, `${game.type}:${game.difficulty}`, game.score,
      game.bestStreak, game.correct, game.incorrect, game.activeMs, endedAt]);
  }
  gameRecords() { return rows(this.#db, 'SELECT * FROM game_records ORDER BY ended_at DESC,id'); }
  checkpointGameSession(id, checkpointId, durationMs) {
    return this.#enqueue(() => this.#save(db => {
      textId(id); textId(checkpointId); stamp(durationMs);
      requireValue(durationMs <= 3600000, 'INVALID_INPUT', 'Oyun süresi geçersiz.');
      const s = rows(db, 'SELECT * FROM study_sessions WHERE id=?', [id])[0];
      requireValue(s, 'SESSION_INVALID', 'Oyun bulunamadı.');
      const plan = JSON.parse(s.session_state_json);
      requireValue(validGame(plan.game), 'GAME_INVALID', 'Oyun durumu geçersiz.');
      const prior = plan.game.checkpointDurations ?? {};
      if (Object.hasOwn(prior, checkpointId)) {
        requireValue(prior[checkpointId] === durationMs, 'CHECKPOINT_CONFLICT',
          'Aynı duraklatma kimliği farklı süreyle kullanılamaz.');
        return { duplicate: true, activeMs: plan.game.activeMs };
      }
      // Eski yedekte yalnız son kimlik bulunabilir; onu da yeniden sayma.
      if (plan.game.lastCheckpointId === checkpointId) return { duplicate: true, activeMs: plan.game.activeMs };
      requireValue(s.status === 'active', 'SESSION_INVALID', 'Açık oyun yok.');
      const accepted = Math.min(durationMs,
        Math.max(0, (plan.game.timeLimitMs ?? Number.MAX_SAFE_INTEGER) - plan.game.activeMs));
      plan.game.activeMs += accepted;
      plan.game.checkpointDurations = { ...prior, [checkpointId]: durationMs };
      plan.game.lastCheckpointId = checkpointId;
      if (accepted) (plan.game.durationEvents ??= []).push({ at: stamp(this.#clock()), durationMs: accepted });
      db.run('UPDATE study_sessions SET session_state_json=?,active_duration_ms=? WHERE id=?',
        [JSON.stringify(plan), plan.game.activeMs, id]);
      return { duplicate: false, activeMs: plan.game.activeMs, acceptedMs: accepted };
    }));
  }
  extendGameSession(id, meaningIds) {
    return this.#enqueue(() => this.#save(db => {
      textId(id);
      requireValue(Array.isArray(meaningIds) && meaningIds.length > 0 && meaningIds.length <= 100,
        'INVALID_INPUT', 'Yeni oyun soruları geçersiz.');
      const s = rows(db, 'SELECT * FROM study_sessions WHERE id=?', [id])[0];
      requireValue(s?.status === 'active', 'SESSION_INVALID', 'Açık oyun yok.');
      const plan = JSON.parse(s.session_state_json);
      requireValue(validGame(plan.game) && ['timed', 'endless', 'streak'].includes(plan.game.type)
        && plan.index === plan.ids.length && plan.contentVersion === this.#words.info.content_version,
        'GAME_INVALID', 'Oyun yeni soru almaya hazır değil.');
      const used = new Set(plan.ids);
      for (const meaningId of meaningIds) {
        const meaning = this.#words.getMeaning(positiveId(meaningId));
        requireValue(meaning?.active && !used.has(meaningId), 'CONTENT_ID', 'Yeni oyun sorusu aynı anlamı yineleyemez.');
        used.add(meaningId);
      }
      plan.ids.push(...meaningIds);
      db.run('UPDATE study_sessions SET session_state_json=? WHERE id=?', [JSON.stringify(plan), id]);
      return { added: meaningIds.length };
    }));
  }
  finishGameSession(id, durationMs = 0) {
    return this.#enqueue(() => this.#save(db => {
      textId(id); stamp(durationMs);
      requireValue(durationMs <= 3600000, 'INVALID_INPUT', 'Oyun süresi geçersiz.');
      const existing = rows(db, 'SELECT * FROM game_records WHERE id=?', [`game:${id}`])[0];
      if (existing) return { duplicate: true, record: existing };
      const s = rows(db, 'SELECT * FROM study_sessions WHERE id=?', [id])[0];
      requireValue(s?.status === 'active', 'SESSION_INVALID', 'Açık oyun yok.');
      const plan = JSON.parse(s.session_state_json);
      requireValue(validGame(plan.game), 'GAME_INVALID', 'Oyun durumu geçersiz.');
      const endedAt = stamp(this.#clock());
      const accepted = Math.min(durationMs,
        Math.max(0, (plan.game.timeLimitMs ?? Number.MAX_SAFE_INTEGER) - plan.game.activeMs));
      plan.game.activeMs += accepted;
      if (accepted) (plan.game.durationEvents ??= []).push({ at: endedAt, durationMs: accepted });
      db.run('UPDATE study_sessions SET status=?,end_at=?,session_state_json=?,active_duration_ms=? WHERE id=?',
        ['completed', endedAt, JSON.stringify(plan), plan.game.activeMs, id]);
      this.#insertGameRecord(db, id, plan.game, endedAt);
      return { duplicate: false, record: rows(db, 'SELECT * FROM game_records WHERE id=?', [`game:${id}`])[0] };
    }));
  }
  setPermanentSchedule(meaningId, { nextReview, intervalDays }) {
    return this.#enqueue(() => this.#save(db => {
      stamp(nextReview);
      requireValue(Number.isFinite(intervalDays) && intervalDays >= 0, 'INVALID_INPUT', 'Tekrar aralığı geçersiz.');
      this.#ensureMeaning(db, meaningId);
      db.run('UPDATE word_progress SET next_review=?,interval_days=? WHERE meaning_id=?', [nextReview, intervalDays, meaningId]);
      return {};
    }));
  }
  setExamSchedule(meaningId, { examDate, nextReview, intervalHours }) {
    return this.#enqueue(() => this.#save(db => {
      stamp(nextReview);
      requireValue(typeof examDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(examDate)
        && Number.isFinite(Date.parse(examDate)) && new Date(examDate).toISOString().slice(0, 10) === examDate
        && Number.isFinite(intervalHours) && intervalHours >= 0, 'INVALID_INPUT', 'Sınav tarihi veya tekrar aralığı geçersiz.');
      this.#ensureMeaning(db, meaningId);
      db.run('INSERT INTO exam_review_schedule(meaning_id,exam_date,next_review,interval_hours,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(meaning_id) DO UPDATE SET exam_date=excluded.exam_date,next_review=excluded.next_review,interval_hours=excluded.interval_hours,updated_at=excluded.updated_at',
        [meaningId, examDate, nextReview, intervalHours, stamp(this.#clock())]);
      return {};
    }));
  }
  getProgress(id) { return rows(this.#db, 'SELECT * FROM word_progress WHERE meaning_id=?', [positiveId(id)])[0] ?? null; }
  filterProgress() { return rows(this.#db, 'SELECT meaning_id,status,stage,correct_count,incorrect_count,review_count,lapse_count,last_review,next_review,archived FROM word_progress'); }
  favorites() { return rows(this.#db, 'SELECT word_id,added_at FROM favorites ORDER BY added_at DESC,word_id'); }
  isFavorite(wordId) { return Boolean(rows(this.#db, 'SELECT 1 FROM favorites WHERE word_id=?', [positiveId(wordId)]).length); }
  setFavorite(wordId, enabled) {
    return this.#enqueue(() => this.#save(db => {
      requireValue(typeof enabled === 'boolean' && this.#words.getWord(positiveId(wordId))?.active,
        'CONTENT_ID', 'Favori kelime etkin içerikte bulunamadı.');
      if (enabled) db.run('INSERT OR IGNORE INTO favorites(word_id,added_at) VALUES(?,?)', [wordId, stamp(this.#clock())]);
      else db.run('DELETE FROM favorites WHERE word_id=?', [wordId]);
      return { wordId, favorite: enabled };
    }));
  }
  customLists() { return rows(this.#db, 'SELECT id,name,created_at,updated_at FROM custom_lists ORDER BY updated_at DESC,id'); }
  listItems(listId = null) {
    return listId == null ? rows(this.#db, 'SELECT list_id,meaning_id,added_at FROM custom_list_items ORDER BY list_id,meaning_id')
      : rows(this.#db, 'SELECT list_id,meaning_id,added_at FROM custom_list_items WHERE list_id=? ORDER BY meaning_id', [textId(listId)]);
  }
  createList(name, id = this.#newId()) {
    return this.#enqueue(() => this.#save(db => {
      requireValue(typeof name === 'string' && name.trim().length > 0 && name.trim().length <= 60,
        'INVALID_INPUT', 'Liste adı 1–60 karakter olmalı.');
      textId(id); const now = stamp(this.#clock());
      requireValue(!rows(db, 'SELECT 1 FROM custom_lists WHERE id=?', [id]).length, 'INVALID_INPUT', 'Liste kimliği zaten kullanılıyor.');
      db.run('INSERT INTO custom_lists(id,name,created_at,updated_at) VALUES(?,?,?,?)', [id, name.trim(), now, now]);
      return { id };
    }));
  }
  renameList(id, name) {
    return this.#enqueue(() => this.#save(db => {
      textId(id);
      requireValue(typeof name === 'string' && name.trim().length > 0 && name.trim().length <= 60,
        'INVALID_INPUT', 'Liste adı 1–60 karakter olmalı.');
      requireValue(rows(db, 'SELECT 1 FROM custom_lists WHERE id=?', [id]).length, 'INVALID_INPUT', 'Liste bulunamadı.');
      db.run('UPDATE custom_lists SET name=?,updated_at=? WHERE id=?', [name.trim(), stamp(this.#clock()), id]);
      return { id };
    }));
  }
  deleteList(id) {
    return this.#enqueue(() => this.#save(db => {
      textId(id);
      db.run('DELETE FROM custom_lists WHERE id=?', [id]);
      return { id };
    }));
  }
  setListItem(listId, meaningId, enabled) {
    return this.#enqueue(() => this.#save(db => {
      textId(listId); positiveId(meaningId);
      requireValue(typeof enabled === 'boolean' && rows(db, 'SELECT 1 FROM custom_lists WHERE id=?', [listId]).length,
        'INVALID_INPUT', 'Özel liste bulunamadı.');
      const meaning = this.#words.getMeaning(meaningId);
      requireValue(meaning?.active && this.#words.getWord(meaning.word_id)?.active,
        'CONTENT_ID', 'Liste anlamı etkin içerikte bulunamadı.');
      if (enabled) db.run('INSERT OR IGNORE INTO custom_list_items(list_id,meaning_id,added_at) VALUES(?,?,?)',
        [listId, meaningId, stamp(this.#clock())]);
      else db.run('DELETE FROM custom_list_items WHERE list_id=? AND meaning_id=?', [listId, meaningId]);
      db.run('UPDATE custom_lists SET updated_at=? WHERE id=?', [stamp(this.#clock()), listId]);
      return { listId, meaningId, included: enabled };
    }));
  }
  scheduleRows(examDate = null) {
    return rows(this.#db, `SELECT p.meaning_id,p.last_review,p.next_review,p.stage,p.lapse_count,p.interval_days,
      e.exam_date,e.next_review AS exam_next_review
      FROM word_progress p LEFT JOIN exam_review_schedule e ON e.meaning_id=p.meaning_id AND e.exam_date=?`, [examDate]);
  }
  newMeaningCount(now = this.#clock()) {
    const start = new Date(now); start.setHours(0, 0, 0, 0);
    const end = new Date(start); end.setDate(end.getDate() + 1);
    return rows(this.#db, `SELECT count(DISTINCT h.meaning_id) AS n
      FROM review_history h JOIN word_progress p ON p.meaning_id=h.meaning_id
      WHERE p.archived=0 AND h.result<>'skipped' AND h.reviewed_at>=? AND h.reviewed_at<?
        AND NOT EXISTS (SELECT 1 FROM review_history earlier
          WHERE earlier.meaning_id=h.meaning_id AND earlier.result<>'skipped'
            AND earlier.reviewed_at<h.reviewed_at)`,
    [start.getTime(), end.getTime()])[0].n;
  }
  activeSession() {
    const s = rows(this.#db, "SELECT * FROM study_sessions WHERE status='active' AND method<>'technical_test' ORDER BY start_at DESC LIMIT 1")[0];
    return s ? { ...s, plan: JSON.parse(s.session_state_json) } : null;
  }
  screeningResult() {
    const state = this.setting('a8Screening');
    if (!validScreeningState(state) || state.contentVersion !== this.#words.info.content_version) return null;
    const counts = Object.fromEntries(['known', 'hard', 'unknown', 'skipped'].map(result =>
      [result, state.observations.filter(x => x.result === result).length]));
    return { total: state.ids.length, index: state.index, completed: state.index === state.ids.length,
      answered: counts.known + counts.hard + counts.unknown,
      known: counts.known, hard: counts.hard, unknown: counts.unknown, skipped: counts.skipped,
      currentMeaningId: state.ids[state.index] ?? null };
  }
  startScreening(ids) {
    return this.#enqueue(() => this.#save(db => {
      requireValue(Array.isArray(ids) && [30, 100].includes(ids.length)
        && new Set(ids).size === ids.length, 'INVALID_INPUT', 'Seviye tarama örneklemi geçersiz.');
      const words = new Set();
      for (const id of ids) {
        const m = this.#words.getMeaning(positiveId(id));
        requireValue(m?.active && this.#words.getWord(m.word_id)?.active && !words.has(m.word_id),
          'CONTENT_ID', 'Tarama örneklemi farklı etkin kelimelerden oluşmalı.');
        words.add(m.word_id);
      }
      const existing = this.screeningResult();
      requireValue(!existing || existing.completed, 'SESSION_ACTIVE', 'Önce yarım kalan seviye taramasını bitirin veya atlayın.');
      const prior = this.setting('a8Screening'), history = this.setting('a8ScreeningHistory', []);
      requireValue(prior == null || validScreeningState(prior), 'BACKUP_INVALID', 'Eski tarama kaydı geçersiz; mevcut kayıt korunuyor.');
      requireValue(Array.isArray(history), 'BACKUP_INVALID', 'Tarama geçmişi geçersiz; mevcut kayıt korunuyor.');
      if (prior) {
        history.push(prior);
        db.run("INSERT INTO settings(key,value_json) VALUES('a8ScreeningHistory',?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json", [JSON.stringify(history)]);
      }
      const state = { contentVersion: this.#words.info.content_version, ids, index: 0, observations: [] };
      db.run("INSERT INTO settings(key,value_json) VALUES('a8Screening',?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json", [JSON.stringify(state)]);
      return { total: ids.length };
    }));
  }
  recordScreening(meaningId, index, result) {
    return this.#enqueue(() => this.#save(db => {
      requireValue(['known', 'hard', 'unknown', 'skipped'].includes(result) && Number.isInteger(index),
        'INVALID_INPUT', 'Seviye tarama cevabı geçersiz.');
      const state = this.setting('a8Screening');
      requireValue(validScreeningState(state) && state.contentVersion === this.#words.info.content_version
        && state.ids?.[index] === positiveId(meaningId), 'SESSION_INVALID', 'Seviye tarama anlamı veya sürümü değişti.');
      if (index < state.index && state.observations[index]?.result === result) return { duplicate: true };
      requireValue(index === state.index, 'SESSION_INVALID', 'Seviye tarama sırası değişti.');
      state.observations.push({ meaningId, result, observedAt: stamp(this.#clock()) });
      state.index++;
      db.run("UPDATE settings SET value_json=? WHERE key='a8Screening'", [JSON.stringify(state)]);
      return { index: state.index, total: state.ids.length };
    }));
  }
  endScreening() {
    return this.#enqueue(() => this.#save(db => {
      const state = this.setting('a8Screening');
      requireValue(validScreeningState(state), 'SESSION_INVALID', 'Açık seviye taraması yok.');
      state.index = state.ids.length;
      db.run("UPDATE settings SET value_json=? WHERE key='a8Screening'", [JSON.stringify(state)]);
      return { completed: true };
    }));
  }
  endSession(id) {
    return this.#enqueue(() => this.#save(db => {
      textId(id);
      const session = rows(db, 'SELECT * FROM study_sessions WHERE id=?', [id])[0];
      if (session?.status === 'active' && JSON.parse(session.session_state_json).game) {
        const game = JSON.parse(session.session_state_json).game, endedAt = stamp(this.#clock());
        this.#insertGameRecord(db, id, game, endedAt);
        db.run("UPDATE study_sessions SET status='completed',end_at=?,active_duration_ms=? WHERE id=?",
          [endedAt, game.activeMs, id]);
      } else db.run("UPDATE study_sessions SET status='abandoned',end_at=? WHERE id=? AND status='active'", [stamp(this.#clock()), id]);
      return {};
    }));
  }
  setting(key, fallback = null) {
    try { return JSON.parse(rows(this.#db, 'SELECT value_json FROM settings WHERE key=?', [key])[0]?.value_json ?? 'null') ?? fallback; }
    catch { return fallback; }
  }
  setSetting(key, value) {
    return this.#enqueue(() => this.#save(db => {
      const valid = key === 'dailyNewLimit' ? Number.isInteger(value) && value >= 0 && value <= 100
        : ['theme', 'examDate'].includes(key) && typeof value === 'string' && value.length < 100;
      requireValue(valid, 'INVALID_INPUT', 'Ayar geçersiz.');
      db.run('INSERT INTO settings(key,value_json) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json', [key, JSON.stringify(value)]); return {};
    }));
  }
  statistics(now = this.#clock()) {
    const p = rows(this.#db, 'SELECT status,count(*) AS n FROM word_progress WHERE archived=0 GROUP BY status');
    const start = new Date(now); start.setHours(0, 0, 0, 0);
    const end = new Date(start); end.setDate(end.getDate() + 1);
    const totals = rows(this.#db, `SELECT count(*) AS reviews,
      coalesce(sum(result='correct'),0) AS correct,coalesce(sum(result='incorrect'),0) AS incorrect,
      coalesce(sum(result IN ('known','hard','unknown')),0) AS selfReports,coalesce(sum(result='skipped'),0) AS skipped,
      coalesce(sum(reviewed_at>=? AND reviewed_at<?),0) AS today FROM review_history`, [start.getTime(), end.getTime()])[0];
    return { levels: Object.fromEntries(p.map(x => [x.status, x.n])), ...totals,
      accuracy: totals.correct + totals.incorrect ? Math.round(100 * totals.correct / (totals.correct + totals.incorrect)) : null,
      due: rows(this.#db, `SELECT count(*) AS n FROM word_progress WHERE archived=0
        AND (next_review<=? OR (next_review IS NULL AND last_review IS NOT NULL))`, [now])[0].n };
  }
  checkUpdate(words) { return checkContentCompatibility(this.#db, metadata(this.#db), words); }
  exportBackup() {
    return this.#enqueue(async () => {
      requireValue(this.#envelope, 'BACKUP_INVALID', 'Henüz kalıcı kişisel kayıt yok.');
      const e = this.#envelope;
      let binary = ''; const bytes = new Uint8Array(e.bytes);
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return JSON.stringify({ format: 'yds-progress-backup-v1', ...e, bytes: btoa(binary) });
    });
  }
  restoreBackup(text) {
    return this.#enqueue(async () => {
      requireValue(typeof text === 'string' && text.length <= 48 * 1024 * 1024, 'BACKUP_INVALID', 'Yedek boyutu geçersiz.');
      let envelope;
      try {
        envelope = JSON.parse(text);
        requireValue(envelope.format === 'yds-progress-backup-v1' && typeof envelope.bytes === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(envelope.bytes), 'BACKUP_INVALID', 'Yedek biçimi geçersiz.');
        envelope.bytes = Uint8Array.from(atob(envelope.bytes), c => c.charCodeAt(0)).buffer;
      } catch (error) { throw new AppError('BACKUP_INVALID', 'Yedek dosyası okunamadı.', error); }
      const { db: restored, compatibility } = await this.#validateEnvelope(envelope);
      try {
        requireValue(!compatibility.issues.length, 'CONTENT_ID', 'Yedekte mevcut içerikle uyuşmayan kimlikler var.');
        const tables = ['word_progress', 'exam_review_schedule', 'study_sessions', 'question_history', 'review_history',
          'favorites', 'custom_lists', 'custom_list_items', 'settings', 'user_confusions', 'game_records', 'achievements', 'daily_stats', 'content_id_archive'];
        return await this.#save(db => {
          for (const table of [...tables].reverse()) db.run(`DELETE FROM ${table}`);
          for (const table of tables) {
            const columns = rows(restored, `PRAGMA table_info(${table})`).map(c => c.name);
            for (const row of rows(restored, `SELECT * FROM ${table}`)) db.run(`INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`, columns.map(c => row[c]));
          }
          db.run("UPDATE study_sessions SET status='abandoned' WHERE status IN ('active','paused')");
          putMetadata(db, { content_version_seen: this.#words.info.content_version });
          return { restored: true };
        }, 'restore');
      } finally { restored.close(); }
    });
  }
  getExamSchedule(id) { return rows(this.#db, 'SELECT * FROM exam_review_schedule WHERE meaning_id=?', [positiveId(id)])[0] ?? null; }
  history(limit = 25) {
    requireValue(Number.isInteger(limit) && limit > 0 && limit <= 100, 'INVALID_INPUT', 'Geçmiş sınırı 1–100 olmalı.');
    return rows(this.#db, 'SELECT * FROM review_history ORDER BY reviewed_at DESC,id LIMIT ?', [limit]);
  }
  contextReviewCount(id) {
    return rows(this.#db, "SELECT count(*) AS n FROM review_history WHERE meaning_id=? AND method='context_learning' AND result<>'skipped'", [positiveId(id)])[0].n;
  }
  recoveryBytes() { return this.#bytes.slice(); }
  close() {
    if (this.#closePromise) return this.#closePromise;
    this.#closing = true;
    clearInterval(this.#timer);
    this.#closePromise = (async () => {
      await this.#queue;
      if (this.#lease) await this.#storage.release(this.#lease).catch(() => {});
      this.#lease = null; this.#closed = true;
      this.#db?.close(); this.#storage.close();
    })();
    return this.#closePromise;
  }
}
