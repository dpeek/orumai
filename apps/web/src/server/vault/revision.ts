// Bitwarden's Rust SDK drops fractional seconds on edits. Round up when
// issuing revisions so a pre-upgrade truncated (possibly stale) revision
// can never match a newer, fractional revision from the same second.
// Every mutation advances that item by at least one second, independently
// of writes to unrelated items. D1 still compares exact millisecond values.
export const itemRevisionStep = 1000;

export const cipherRevision = (revision: number) =>
  Math.ceil(revision / itemRevisionStep) * itemRevisionStep;

export const matchesCipherRevision = (current: number, expected: number) =>
  current === expected || cipherRevision(current) === expected;
