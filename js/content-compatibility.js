import { contentSequence, requireValue, rows } from './core.js';

export function checkContentCompatibility(db, info, words) {
  requireValue(info.dataset_id === words.info.dataset_id, 'DATASET_MISMATCH', 'Kişisel veri ile ortak içeriğin dataset kimliği farklı; kayıt korunuyor.');
  const previous = contentSequence(info.content_version_seen, info.dataset_id);
  const current = contentSequence(words.info.content_version, words.info.dataset_id);
  requireValue(current >= previous, 'CONTENT_ROLLBACK', 'Kişisel geçmiş daha yeni içeriğe bağlı. Eski içerikle yazım kapalı.');
  const issues = [];
  const meanings = new Map();
  const wordIds = new Map();
  let lookup;
  const identities = () => lookup ??= words.identityLookup();
  const getMeaning = id => { if (!meanings.has(id)) meanings.set(id, identities().getMeaning(id)); return meanings.get(id); };
  const getWord = id => { if (!wordIds.has(id)) wordIds.set(id, identities().getWord(id)); return wordIds.get(id); };
  const pairs = rows(db, 'SELECT meaning_id,word_id FROM word_progress UNION SELECT meaning_id,word_id FROM review_history');
  for (const pair of pairs) {
    const meaning = getMeaning(pair.meaning_id);
    if (meaning && meaning.word_id !== pair.word_id) issues.push({ type: 'meaning', id: pair.meaning_id, reason: 'word_mismatch' });
    getWord(pair.word_id);
  }
  const otherMeanings = rows(db, `SELECT meaning_id AS id FROM custom_list_items
    UNION SELECT meaning_id FROM question_history
    UNION SELECT selected_meaning_id FROM review_history WHERE selected_meaning_id IS NOT NULL
    UNION SELECT target_meaning_id FROM user_confusions UNION SELECT selected_meaning_id FROM user_confusions`);
  for (const { id } of otherMeanings) getMeaning(id);
  for (const { word_id: id } of rows(db, 'SELECT word_id FROM favorites')) getWord(id);
  for (const [id, meaning] of meanings) {
    if (!meaning || !meaning.active) issues.push({ type: 'meaning', id, reason: meaning ? 'inactive' : 'unknown', transitions: words.transitions(id) });
    if (meaning) getWord(meaning.word_id);
  }
  for (const [id, word] of wordIds) {
    if (!word || !word.active) issues.push({ type: 'word', id, reason: word ? 'inactive' : 'unknown', transitions: words.transitions(id, 'word') });
  }
  // Bilinmeyen/pasif kimlikler ve split/merge burada taşınmaz veya silinmez.
  return { needsUpdate: current > previous, issues };
}
