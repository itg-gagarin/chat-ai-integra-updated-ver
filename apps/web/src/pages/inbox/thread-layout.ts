import { formatDate } from '../../ui/format.ts';
import { t } from '../../i18n/t.ts';

/** "Today", "Yesterday" or the ISO date: the line between two days of a conversation. */
export function dayLabel(value: string, now: Date = new Date()): string {
  const day = formatDate(value);
  if (day === formatDate(now)) return t('Today');
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  return day === formatDate(yesterday) ? t('Yesterday') : day;
}

export type MessagePlace = {
  /** Set on the first message of a day: the label of the divider above it. */
  day: string | null;
  /** The first of a run by one sender: it carries the name, the ones after it do not repeat it. */
  first: boolean;
};

/**
 * Where names and day lines go in a thread, oldest first. `sender` tells people apart (the customer,
 * the assistant, each colleague); a new day starts a new run, so its first message is named again.
 */
export function placeMessages(messages: ReadonlyArray<{ id: string; at: string; sender: string }>, now: Date = new Date()): Map<string, MessagePlace> {
  const places = new Map<string, MessagePlace>();
  messages.forEach((message, index) => {
    const before = messages[index - 1];
    const newDay = !before || formatDate(before.at) !== formatDate(message.at);
    places.set(message.id, { day: newDay ? dayLabel(message.at, now) : null, first: newDay || before.sender !== message.sender });
  });
  return places;
}
