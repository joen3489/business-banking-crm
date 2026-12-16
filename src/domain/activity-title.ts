const NOTE_WORDS = 8;

/**
 * What an activity is called wherever it is listed beside its kind: its subject, else the first
 * words of its notes. A subject that only repeats the kind ("Call" on a call) is no subject, so a
 * row never reads "Call Call".
 */
export function activityTitle(row: { kind: string; subject: string | null; body?: string | null }) {
  const subject = row.subject?.trim() ?? '';
  if (subject && subject.toLowerCase() !== row.kind.replaceAll('_', ' ')) {
    return subject;
  }
  const noteWords = (row.body ?? '').trim().split(/\s+/).filter(Boolean);
  if (noteWords.length === 0) {
    return 'No subject';
  }
  const shown = noteWords.slice(0, NOTE_WORDS).join(' ');
  return noteWords.length > NOTE_WORDS ? `${shown}…` : shown;
}
