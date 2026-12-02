/** Live notifications may arrive before recovery. Do not jump over missing bars. */
export function contiguousBars<T extends { openTime: Date }>(
  bars: T[],
  cursor: Date | null,
  width: number,
): T[] {
  const sorted = [...bars].sort((a, b) => a.openTime.getTime() - b.openTime.getTime());
  let expected = cursor ? cursor.getTime() + width : sorted[0]?.openTime.getTime();
  const result: T[] = [];
  for (const b of sorted) {
    const time = b.openTime.getTime();
    if (time < expected) continue;
    if (time !== expected) break;
    result.push(b);
    expected += width;
  }
  return result;
}
