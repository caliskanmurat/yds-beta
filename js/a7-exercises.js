// A7 yöntemleri içerik doğrulamasını uygulama katmanında yapar; ortak DB salt okunur kalır.
import { requireValue, sha256 } from './core.js';

export const methodNames = Object.freeze({ card: 'İngilizce → Türkçe kart', reverse: 'Türkçe → İngilizce kart',
  choice: 'Çoktan seçmeli test', typing: 'Önceki yazma oturumu', synonym: 'Eş anlam',
  antonym: 'Zıt anlam', cloze: 'Önceki boşluk oturumu', matching: 'Kelime eşleştirme',
  context: 'Bağlam İçinde Öğrenme' });
export const typedKinds = Object.freeze(['a7-typing-v1', 'a7-cloze-v1']);
const usable = m => m?.active && ['unreviewed', 'verified'].includes(m.verification_status);
const trKey = text => String(text ?? '').normalize('NFKC').toLocaleLowerCase('tr-TR')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export const englishKey = text => String(text ?? '').normalize('NFKC').toLocaleLowerCase('en-US')
  .replace(/\s+/g, ' ').trim();
const translationIndexes = new WeakMap();
const localAiRelations = new WeakMap();

function translationIndex(words) {
  const source = words.questionIndex?.() ?? words;
  if (!translationIndexes.has(source)) {
    const byTranslation = new Map();
    for (const m of source.studyMeanings()) {
      if (!usable(m) || !source.getWord(m.word_id)?.active) continue;
      const key = trKey(m.meaning_tr);
      if (!key) continue;
      if (!byTranslation.has(key)) byTranslation.set(key, new Set());
      byTranslation.get(key).add(m.word_id);
    }
    translationIndexes.set(source, byTranslation);
  }
  return { source, byTranslation: translationIndexes.get(source) };
}

// Eski kişisel soru snapshot'larını doğrulamak için saklanır; yeni soru üretiminde kullanılmaz.
function legacyTypingExercise(words, meaningId) {
  const { source, byTranslation } = translationIndex(words);
  const m = source.getMeaning(meaningId), word = m && source.getWord(m.word_id);
  const key = trKey(m?.meaning_tr);
  if (!usable(m) || !word?.active || !key || byTranslation.get(key)?.size !== 1 || !englishKey(word.lemma)) return null;
  return { kind: 'a7-typing-v1', datasetId: source.info.dataset_id, contentVersion: source.info.content_version,
    question: { id: m.id, meaning_id: m.id, question_type: 'typing_tr_en', stem: m.meaning_tr,
      context: m.part_of_speech }, expected: word.lemma };
}

function legacyClozeExercise(words, meaningId) {
  const m = words.getMeaning(meaningId);
  if (!usable(m) || !words.getWord(m.word_id)?.active || !words.examples) return null;
  const e = words.examples(meaningId, 100).find(row => row.cloze_eligible === 1 && row.verification_status === 'verified'
    && typeof row.target_form === 'string' && englishKey(row.target_form)
    && Number.isInteger(row.blank_start) && Number.isInteger(row.blank_end)
    && row.blank_start >= 0 && row.blank_end > row.blank_start
    && row.sentence_en.slice(row.blank_start, row.blank_end) === row.target_form);
  if (!e) return null;
  return { kind: 'a7-cloze-v1', datasetId: words.info.dataset_id, contentVersion: words.info.content_version,
    question: { id: e.id, meaning_id: m.id, question_type: 'cloze',
      stem: `${e.sentence_en.slice(0, e.blank_start)}_____${e.sentence_en.slice(e.blank_end)}`,
      context: e.sentence_tr ?? '' }, expected: e.target_form };
}

export function legacyClozeSnapshot(words, meaningId) {
  const m = words.getMeaning(meaningId);
  if (!m?.active || m.verification_status !== 'verified' || m.verification_method !== 'human'
    || !m.verified_by || m.verified_at == null
    || !words.getWord(m.word_id)?.active || !words.approvedClozeQuestion) return null;
  for (const e of words.examples(meaningId, 100)) {
    if (e.cloze_eligible !== 1 || e.verification_status !== 'verified' || e.verification_method !== 'human'
      || !e.verified_by || e.verified_at == null || typeof e.target_form !== 'string'
      || !englishKey(e.target_form) || !Number.isInteger(e.blank_start) || !Number.isInteger(e.blank_end)
      || e.blank_start < 0 || e.blank_end <= e.blank_start
      || e.sentence_en.slice(e.blank_start, e.blank_end) !== e.target_form) continue;
    const before = e.sentence_en.slice(0, e.blank_start).toLocaleLowerCase('en-US');
    const after = e.sentence_en.slice(e.blank_end).toLocaleLowerCase('en-US');
    const target = e.target_form.toLocaleLowerCase('en-US');
    if (before.includes(target) || after.includes(target)) continue;
    const stem = `${e.sentence_en.slice(0, e.blank_start)}_____${e.sentence_en.slice(e.blank_end)}`;
    const approved = words.approvedClozeQuestion(meaningId, stem);
    const options = approved?.options;
    if (!options || options.length !== 4 || options.filter(x => x.is_correct === 1).length !== 1
      || !options.every(x => englishKey(x.option_text))
      || new Set(options.map(x => englishKey(x.option_text))).size !== 4
      || englishKey(options.find(x => x.is_correct === 1).option_text) !== englishKey(e.target_form)) continue;
    return { kind: 'a7-cloze-choice-v1', datasetId: words.info.dataset_id,
      contentVersion: words.info.content_version,
      question: { ...approved.question, example_id: e.id, context: e.sentence_tr ?? '' }, options };
  }
  return null;
}

// Yalnız aynı anlamın güvenli konumlu özgün örnekleri kullanılır. Eski cloze
// doğrulaması geriye dönük kayıtlar için yukarıda saklanır; yeni soru üretilmez.
export function contextCard(words, meaningId, reviewCount = 0) {
  const m = words.getMeaning(meaningId), word = m && words.getWord(m.word_id);
  if (!usable(m) || !word?.active || !Number.isInteger(reviewCount) || reviewCount < 0) return null;
  const candidates = words.examples(meaningId, 100).filter(e =>
    e.meaning_id === meaningId && e.source_redistribution_allowed === 1
    && typeof e.sentence_en === 'string' && e.sentence_en.trim()
    && typeof e.sentence_tr === 'string' && e.sentence_tr.trim()
    && typeof e.target_form === 'string' && englishKey(e.target_form) === englishKey(word.lemma)
    && Number.isInteger(e.blank_start) && Number.isInteger(e.blank_end)
    && e.blank_start >= 0 && e.blank_end > e.blank_start
    && e.sentence_en.slice(e.blank_start, e.blank_end) === e.target_form);
  if (!candidates.length) return null;
  const e = candidates[reviewCount % candidates.length];
  return { exampleId: e.id, meaningId, sentenceEn: e.sentence_en, sentenceTr: e.sentence_tr,
    targetStart: e.blank_start, targetEnd: e.blank_end, targetForm: e.target_form };
}

function localEntryMatches(words, entry) {
  if (!entry || !['synonym', 'antonym'].includes(entry.type)
    || !Number.isInteger(entry.relation_id) || !/^[a-f0-9]{64}$/.test(entry.content_hash)
    || !/^[a-f0-9]{64}$/.test(entry.question_sha256)) return false;
  const relation = words.relations(entry.source.meaning_id, entry.type, 100)
    .find(x => x.id === entry.relation_id);
  if (!relation || relation.verified !== 0 || relation.relation_type !== entry.type
    || relation.meaning_a_id !== entry.source.meaning_id
    || relation.meaning_b_id !== entry.target.meaning_id) return false;
  for (const side of [entry.source, entry.target]) {
    const meaning = words.getMeaning(side.meaning_id), word = meaning && words.getWord(meaning.word_id);
    if (!usable(meaning) || !word?.active || meaning.word_id !== side.word_id
      || meaning.part_of_speech !== side.part_of_speech
      || meaning.meaning_tr !== side.meaning_tr || meaning.definition_en !== side.definition_en
      || word.lemma !== side.lemma || !words.examples(side.meaning_id, 100)
        .some(x => x.id === side.example_id && x.sentence_en === side.sentence_en
          && x.source_redistribution_allowed === 1)) return false;
  }
  return entry.source.word_id !== entry.target.word_id;
}

// Bu işlev yalnız localhost test açılışında çağrılır. Normal uygulamada kayıt yoktur.
export async function activateLocalAiRelations(words, overlay) {
  requireValue(overlay?.schema_version === 'a7-local-ai-relations-1'
    && overlay.local_test_only === true && overlay.model_identity_verified === false
    && overlay.human_verified === false && overlay.production_approved === false
    && overlay.source_db_sha256 === words.databaseHash
    && overlay.content_version === words.info.content_version
    && Array.isArray(overlay.entries) && overlay.entries.length === 84,
  'AI_LOCAL_SCOPE', 'Yerel AI ilişki paketi kapsam veya içerik sürümü uyuşmuyor.');
  const bytes = new TextEncoder().encode(JSON.stringify(overlay.entries));
  requireValue(await sha256(bytes) === overlay.entries_sha256, 'AI_LOCAL_HASH', 'Yerel AI ilişki hash uyuşmuyor.');
  const map = new Map();
  for (const entry of overlay.entries) {
    requireValue(localEntryMatches(words, entry) && !map.has(entry.relation_id),
      'AI_LOCAL_CONTENT', 'Yerel AI ilişkisi anlam, kaynak veya içerik kaydıyla uyuşmuyor.');
    map.set(entry.relation_id, Object.freeze(entry));
  }
  localAiRelations.set(words, map);
  return map.size;
}

export function relationshipCard(words, meaningId, type) {
  if (!['synonym', 'antonym'].includes(type)) return null;
  const m = words.getMeaning(meaningId);
  if (!usable(m) || !words.getWord(m.word_id)?.active) return null;
  const related = [];
  let aiLocal = false;
  for (const r of words.relations(meaningId, type, 100)) {
    const human = m.verification_status === 'verified' && r.verified === 1
      && ['human', 'source_crosscheck'].includes(r.verification_method)
      && r.verified_by && r.verified_at != null && r.meaning_b_id != null;
    const local = localAiRelations.get(words)?.get(r.id);
    const pilot = !human && local && local.type === type
      && (local.source.meaning_id === meaningId || local.target.meaning_id === meaningId)
      && localEntryMatches(words, local);
    if (!human && !pilot) continue;
    const otherId = r.meaning_a_id === meaningId ? r.meaning_b_id : r.meaning_a_id;
    const other = words.getMeaning(otherId), word = other && words.getWord(other.word_id);
    if (other?.active && (pilot || other.verification_status === 'verified')
      && word?.active && word.id !== m.word_id) {
      related.push(word.lemma);
      aiLocal ||= Boolean(pilot);
    }
  }
  const answers = [...new Set(related)];
  return answers.length ? { type, answers, meaningId, aiLocal } : null;
}

export function availableRelationCount(words, type) {
  if (!['synonym', 'antonym'].includes(type)) return 0;
  const local = [...(localAiRelations.get(words)?.values() ?? [])]
    .filter(entry => entry.type === type).length;
  return words.approvedRelationCount(type) + local;
}

export function validateTyped(words, shown) {
  requireValue(typedKinds.includes(shown?.kind) && shown?.question?.meaning_id > 0,
    'QUESTION_STALE', 'Yazılı soru yapısı geçersiz.');
  const expected = shown.kind === 'a7-typing-v1'
    ? legacyTypingExercise(words, shown.question.meaning_id)
    : legacyClozeExercise(words, shown.question.meaning_id);
  requireValue(expected && JSON.stringify(expected) === JSON.stringify(shown),
    'QUESTION_STALE', 'Yazılı soru veya doğrulanmış içerik değişti.');
}

export function validateCloze(words, shown) {
  requireValue(shown?.kind === 'a7-cloze-choice-v1' && shown?.question?.meaning_id > 0,
    'QUESTION_STALE', 'Boşluk sorusu geçersiz.');
  const expected = legacyClozeSnapshot(words, shown.question.meaning_id);
  requireValue(expected && JSON.stringify(expected) === JSON.stringify(shown),
    'QUESTION_STALE', 'Boşluk sorusu veya insan doğrulaması değişti.');
}

export function typedResult(shown, answer) {
  requireValue(typedKinds.includes(shown?.kind) && typeof answer === 'string' && answer.length > 0 && answer.length <= 100,
    'INVALID_INPUT', 'Yazılı cevap 1–100 karakter olmalı.');
  return englishKey(answer) === englishKey(shown.expected);
}
