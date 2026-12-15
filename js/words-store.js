import { AppError, checkDatabase, contentSequence, fetchLocal, metadata, positiveId, requireValue, rows, sha256 } from './core.js';
import { questionIndex } from './question-index.js';
import { priorityIndex } from './priority.js';

function paging(limit = 25, offset = 0) {
  requireValue(Number.isInteger(limit) && limit > 0 && limit <= 100 && Number.isSafeInteger(offset) && offset >= 0,
    'INVALID_INPUT', 'Sayfalama sınırı 1–100, başlangıç sıfır veya pozitif olmalı.');
  return [limit, offset];
}
const questionQueries = [
  'SELECT id,lemma,entry_type,active FROM words',
  'SELECT id,word_id,part_of_speech,meaning_tr,definition_en,cefr_level,verification_status,active FROM meanings ORDER BY id',
  "SELECT meaning_a_id,meaning_b_id,related_text FROM meaning_relations WHERE relation_type IN ('synonym','confusable')",
  'SELECT * FROM word_families'
];

export class WordsStore {
  #db;
  #info;
  #candidates = null;
  #identities = null;
  #questionIndex = null;
  #questionPreparation = null;
  #priority = null;
  #filterData = null;
  #databaseHash;
  constructor(SQL, bytes, expected) {
    let db;
    try {
      db = new SQL.Database(bytes);
      checkDatabase(db);
      const info = metadata(db);
      requireValue(info.schema_version === '2' && expected.schema_version === 2, 'SCHEMA_VERSION', 'İçerik şema sürümü uyuşmuyor.');
      requireValue(info.dataset_id === expected.dataset_id, 'DATASET_MISMATCH', 'İçerik veri seti kimliği uyuşmuyor.');
      requireValue(info.content_version === expected.content_version, 'CONTENT_VERSION', 'İçerik sürümü manifest ile uyuşmuyor.');
      contentSequence(info.content_version, info.dataset_id);
      requireValue(info.data_class === expected.data_class, 'DATA_CLASS', 'İçerik sınıfı uyuşmuyor.');
      db.create_function('fold_tr', value => String(value ?? '').normalize('NFC').toLocaleLowerCase('tr-TR'));
      db.run('PRAGMA query_only=ON');
      this.#db = db;
      this.#info = Object.freeze(info);
      this.#databaseHash = expected.sha256 ?? null;
    } catch (error) {
      db?.close();
      throw error instanceof AppError ? error : new AppError('WORDS_CORRUPT', 'Ortak içerik açılamadı veya şeması bozuk.', error);
    }
  }
  static async load(SQL, manifestUrl = new URL('../data/content-manifest.json', import.meta.url)) {
    const expected = await fetchLocal(manifestUrl, 'json');
    requireValue(typeof expected.database === 'string' && /^words-[a-f0-9]{64}\.db$/.test(expected.database), 'CONTENT_MANIFEST', 'Geçersiz yerel DB dosya adı.');
    const bytes = await fetchLocal(new URL(expected.database, manifestUrl));
    requireValue(await sha256(bytes) === expected.sha256, 'WORDS_HASH', 'words.db SHA-256 özeti uyuşmuyor.');
    return new WordsStore(SQL, bytes, expected);
  }
  get info() { return this.#info; }
  get databaseHash() { return this.#databaseHash; }
  prepareQuestions(yieldTask = () => new Promise(resolve => setTimeout(resolve, 0))) {
    if (this.#questionIndex) return Promise.resolve(this.#questionIndex);
    this.#questionPreparation ??= (async () => {
      const tables = [];
      for (const sql of questionQueries) {
        const statement = this.#db.prepare(sql), result = [];
        try {
          while (statement.step()) {
            result.push(statement.getAsObject());
            if (result.length % 128 === 0) await yieldTask();
          }
        } finally { statement.free(); }
        tables.push(result); await yieldTask();
      }
      // Yarım indeks görünür olmaz; yalnız salt okunur tam sürüm yayımlanır.
      this.#questionIndex ??= questionIndex(this.#info, ...tables);
      return this.#questionIndex;
    })().finally(() => { this.#questionPreparation = null; });
    return this.#questionPreparation;
  }
  questionIndex() {
    this.#questionIndex ??= questionIndex(this.#info, ...questionQueries.map(sql => rows(this.#db, sql)));
    return this.#questionIndex;
  }
  studyCandidates() {
    // İçerik bağlantısı salt okunur ve tek sürüme bağlıdır; dar havuz yeniden sorgulanmaz.
    this.#candidates ??= Object.freeze(rows(this.#db, 'SELECT m.id,m.word_id FROM meanings m JOIN words w ON w.id=m.word_id WHERE m.active=1 AND w.active=1 ORDER BY m.id').map(Object.freeze));
    return this.#candidates;
  }
  priorityIndex() {
    this.#priority ??= priorityIndex(
      rows(this.#db, 'SELECT id,active FROM words ORDER BY id'),
      rows(this.#db, `SELECT o.word_id,o.exam_id,e.year,o.usage_type,o.verification_status,o.match_confidence,o.source_confidence
        FROM exam_occurrences o JOIN exams e ON e.id=o.exam_id WHERE e.is_synthetic=0 ORDER BY o.id`),
      rows(this.#db, 'SELECT word_id,metric_type,verification_status,confidence FROM academic_observations ORDER BY id'));
    return this.#priority;
  }
  priorityHint(wordId) { return this.priorityIndex().get(positiveId(wordId)); }
  identityLookup() {
    if (!this.#identities) {
      const meanings = new Map(rows(this.#db, 'SELECT id,word_id,active FROM meanings').map(m => [m.id, Object.freeze(m)]));
      const words = new Map(rows(this.#db, 'SELECT id,active FROM words').map(w => [w.id, Object.freeze(w)]));
      this.#identities = Object.freeze({ getMeaning: id => meanings.get(id) ?? null, getWord: id => words.get(id) ?? null });
    }
    return this.#identities;
  }
  studyMeanings() { return rows(this.#db, 'SELECT m.* FROM meanings m JOIN words w ON w.id=m.word_id WHERE m.active=1 AND w.active=1 ORDER BY m.id'); }
  filterData() {
    if (this.#filterData) return this.#filterData;
    const meanings = rows(this.#db, `SELECT m.id,m.word_id,m.part_of_speech,m.meaning_tr,m.cefr_level,m.yds_score,
      w.lemma,w.normalized_lemma FROM meanings m JOIN words w ON w.id=m.word_id
      WHERE m.active=1 AND w.active=1 ORDER BY m.id`);
    const topics = rows(this.#db, 'SELECT mt.meaning_id,t.id,t.name_tr FROM meaning_topics mt JOIN topics t ON t.id=mt.topic_id');
    const sources = rows(this.#db, `SELECT ms.meaning_id,s.source_type,ms.verification_status
      FROM meaning_sources ms JOIN sources s ON s.id=ms.source_id`);
    const exams = rows(this.#db, `SELECT DISTINCT o.word_id,e.exam_type,e.year,o.verification_status
      FROM exam_occurrences o JOIN exams e ON e.id=o.exam_id WHERE e.is_synthetic=0`);
    const academics = rows(this.#db, `SELECT DISTINCT word_id FROM academic_observations WHERE metric_type='membership'`);
    const forms = rows(this.#db, 'SELECT word_id,form FROM word_forms');
    const group = (values, key) => {
      const out = new Map();
      for (const value of values) { if (!out.has(value[key])) out.set(value[key], []); out.get(value[key]).push(value); }
      return out;
    };
    this.#filterData = Object.freeze({ meanings: Object.freeze(meanings), topics: Object.freeze(topics),
      topicsByMeaning: group(topics, 'meaning_id'), sourcesByMeaning: group(sources, 'meaning_id'),
      examsByWord: group(exams, 'word_id'), academicWords: new Set(academics.map(x => x.word_id)),
      formsByWord: group(forms, 'word_id') });
    return this.#filterData;
  }
  families(id) { return rows(this.#db, 'SELECT * FROM word_families WHERE word_id=? OR related_word_id=?', [positiveId(id), id]); }
  synonymClosure(id) {
    const ids = new Set([positiveId(id)]), texts = new Set();
    const relations = rows(this.#db, "SELECT meaning_a_id,meaning_b_id,related_text FROM meaning_relations WHERE relation_type='synonym'");
    let changed = true;
    while (changed) {
      changed = false;
      for (const r of relations) {
        if (ids.has(r.meaning_a_id) || ids.has(r.meaning_b_id)) {
          for (const key of ['meaning_a_id', 'meaning_b_id']) if (r[key] && !ids.has(r[key])) { ids.add(r[key]); changed = true; }
          if (r.related_text) texts.add(r.related_text);
        }
      }
    }
    return { ids: [...ids], texts: [...texts] };
  }
  counts() { return rows(this.#db, 'SELECT (SELECT count(*) FROM words) AS words,(SELECT count(*) FROM meanings) AS meanings')[0]; }
  getWord(id) { return rows(this.#db, 'SELECT id,lemma,entry_type,active FROM words WHERE id=?', [positiveId(id)])[0] ?? null; }
  getMeaning(id) { return rows(this.#db, 'SELECT * FROM meanings WHERE id=?', [positiveId(id)])[0] ?? null; }
  questionSnapshot(id) {
    const question = rows(this.#db, 'SELECT id,meaning_id,question_type,stem,explanation_tr,version FROM validated_questions WHERE id=? AND active=1 AND verification_status=\'verified\'', [positiveId(id)])[0];
    requireValue(question && this.getMeaning(question.meaning_id)?.active, 'QUESTION_UNAVAILABLE', 'Soru yeniden doğrulama bekliyor veya aktif değil.');
    const options = rows(this.#db, 'SELECT id,option_text,meaning_id,is_correct,rationale_tr FROM validated_options WHERE question_id=? ORDER BY id', [id]);
    return { datasetId: this.#info.dataset_id, contentVersion: this.#info.content_version, question, options };
  }
  approvedClozeQuestion(meaningId, stem) {
    const question = rows(this.#db, `SELECT id FROM validated_questions WHERE meaning_id=? AND question_type='cloze'
      AND stem=? AND active=1 AND verification_status='verified' AND verification_method='human'
      AND verified_by IS NOT NULL AND verified_at IS NOT NULL ORDER BY id LIMIT 1`, [positiveId(meaningId), stem])[0];
    return question ? this.questionSnapshot(question.id) : null;
  }
  meaningsForWord(id, limit = 100, offset = 0) {
    return rows(this.#db, 'SELECT * FROM meanings WHERE word_id=? ORDER BY id LIMIT ? OFFSET ?', [positiveId(id), ...paging(limit, offset)]);
  }
  search(text, language = 'en', limit = 25, offset = 0) {
    requireValue(typeof text === 'string' && text.length <= 200 && ['en', 'tr'].includes(language), 'INVALID_INPUT', 'Arama metni veya dili geçersiz.');
    const term = text.normalize('NFC').trim().toLocaleLowerCase(language === 'tr' ? 'tr-TR' : 'en-US');
    const page = paging(limit, offset);
    return language === 'en'
      ? rows(this.#db, 'SELECT id,lemma,entry_type FROM words WHERE active=1 AND instr(normalized_lemma,?)>0 ORDER BY normalized_lemma,id LIMIT ? OFFSET ?', [term, ...page])
      : rows(this.#db, 'SELECT m.id AS meaning_id,m.word_id,w.lemma,m.meaning_tr,m.part_of_speech FROM meanings m JOIN words w ON w.id=m.word_id WHERE m.active=1 AND w.active=1 AND instr(fold_tr(m.meaning_tr),?)>0 ORDER BY w.normalized_lemma,m.id LIMIT ? OFFSET ?', [term, ...page]);
  }
  examples(id, limit = 25, offset = 0) {
    return rows(this.#db, `SELECT e.*,s.redistribution_allowed AS source_redistribution_allowed
      FROM examples e LEFT JOIN sources s ON s.id=e.source_id WHERE e.meaning_id=? ORDER BY e.id LIMIT ? OFFSET ?`,
    [positiveId(id), ...paging(limit, offset)]);
  }
  relations(id, type = 'synonym', limit = 25, offset = 0) {
    requireValue(['synonym', 'antonym', 'confusable'].includes(type), 'INVALID_INPUT', 'Geçersiz ilişki türü.');
    return rows(this.#db, 'SELECT * FROM meaning_relations WHERE (meaning_a_id=? OR meaning_b_id=?) AND relation_type=? ORDER BY id LIMIT ? OFFSET ?', [positiveId(id), id, type, ...paging(limit, offset)]);
  }
  approvedRelationCount(type) {
    requireValue(['synonym', 'antonym'].includes(type), 'INVALID_INPUT', 'Geçersiz ilişki türü.');
    return rows(this.#db, `SELECT count(*) AS n FROM meaning_relations r
      JOIN meanings a ON a.id=r.meaning_a_id JOIN meanings b ON b.id=r.meaning_b_id
      JOIN words wa ON wa.id=a.word_id JOIN words wb ON wb.id=b.word_id
      WHERE r.relation_type=? AND r.verified=1 AND r.verification_method IN ('human','source_crosscheck')
        AND r.verified_by IS NOT NULL AND r.verified_at IS NOT NULL
        AND a.active=1 AND b.active=1 AND wa.active=1 AND wb.active=1
        AND a.verification_status='verified' AND b.verification_status='verified'
        AND wa.id<>wb.id`, [type])[0].n;
  }
  collocations(id, limit = 25, offset = 0) {
    return rows(this.#db, 'SELECT * FROM collocations WHERE meaning_id=? ORDER BY id LIMIT ? OFFSET ?', [positiveId(id), ...paging(limit, offset)]);
  }
  topics(id) { return rows(this.#db, 'SELECT t.* FROM topics t JOIN meaning_topics mt ON mt.topic_id=t.id WHERE mt.meaning_id=? ORDER BY t.id', [positiveId(id)]); }
  sources(id) { return rows(this.#db, 'SELECT s.*,ms.evidence_type,ms.evidence_ref,ms.verification_status,ms.verification_method,ms.verified_by,ms.verified_at FROM sources s JOIN meaning_sources ms ON ms.source_id=s.id WHERE ms.meaning_id=? ORDER BY s.id', [positiveId(id)]); }
  transitions(id, type = 'meaning') {
    requireValue(['meaning', 'word'].includes(type), 'INVALID_INPUT', 'Geçersiz kimlik türü.');
    return rows(this.#db, 'SELECT * FROM id_aliases WHERE old_id=? AND entity_type=? ORDER BY id', [positiveId(id), type]);
  }
  close() { this.#db.close(); }
}
