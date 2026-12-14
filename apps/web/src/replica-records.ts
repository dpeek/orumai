export const mergeById = <A extends { readonly id: string }>(
  previous: readonly A[],
  changed: readonly A[],
  removed: readonly string[],
) => {
  const records = new Map(previous.map((item) => [item.id, item]));
  for (const id of removed) records.delete(id);
  for (const item of changed) records.set(item.id, item);
  return [...records.values()];
};

// D1 sorts text by UTF-8 bytes. Compare code points to match that ordering.
export const compareBinary = (left: string, right: string) => {
  for (let offset = 0; offset < Math.min(left.length, right.length);) {
    const a = left.codePointAt(offset)!;
    const b = right.codePointAt(offset)!;
    if (a !== b) return a - b;
    offset += a > 0xffff ? 2 : 1;
  }
  return left.length - right.length;
};
