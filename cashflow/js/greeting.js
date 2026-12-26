// The launcher's greeting lines, by time of day. Pure: the caller passes the local hour.
export const SLOTS = [
  { key: 'late', from: 0, phrases: ['Still up, insomniac', 'The world’s asleep, you’re not', 'Midnight genius at work', 'Your pillow is filing a complaint', 'Night shift of one', 'Quiet hours, loud ideas'] },
  { key: 'morning', from: 5, phrases: ['Rise and shine, early bird', 'Coffee first, conquer after', 'Fresh day, clean slate', 'Look who beat the alarm', 'Sun’s up, so are you', 'Let’s make today count'] },
  { key: 'afternoon', from: 12, phrases: ['Halfway there, keep rolling', 'Lunch done? Back to brilliance', 'Beat that afternoon slump', 'Still crushing it', 'Hydrate, then dominate', 'Momentum looks good on you'] },
  { key: 'evening', from: 17, phrases: ['Golden hour, good work', 'Time to wrap up the wins', 'Clocked out, checking in', 'Sunset check-in', 'You earned this evening', 'How did the day treat you'] },
  { key: 'night', from: 21, phrases: ['Hey night owl', 'One last look before bed', 'Winding down nicely', 'Tomorrow will thank you', 'Stars out, plans in', 'Lights low, goals high'] },
];

export const slotOf = (hour) => SLOTS.findLast((s) => hour >= s.from);

/** One random line per time of day, kept until the app is reopened so redraws don't shuffle it. */
export function createPhrasePicker(random = Math.random) {
  const chosen = new Map();
  return (hour) => {
    const { key, phrases } = slotOf(hour);
    if (!chosen.has(key)) chosen.set(key, phrases[Math.floor(random() * phrases.length)]);
    return chosen.get(key);
  };
}
