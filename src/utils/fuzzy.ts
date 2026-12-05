// Every space-separated part of the query must match: as a substring, or as an in-order subsequence of the text.
// ponytail: boolean match only, no ranking or typo tolerance; add scoring if result order ever matters.
const subseq = (q: string, s: string) => {
  let i = 0;
  for (const c of s) if (c === q[i]) i++;
  return i === q.length;
};

export const fuzzyMatch = (query: string, text: string): boolean => {
  const s = text.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((p) => s.includes(p) || subseq(p, s));
};
