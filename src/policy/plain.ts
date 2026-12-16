/** Own enumerable string-keyed data properties of a plain object, read without invoking accessors. */
export function plainEntries(value: unknown): [string, unknown][] | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto !== Object.prototype && proto !== null) return undefined;
  const out: [string, unknown][] = [];
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") return undefined;
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (d === undefined || !d.enumerable || !("value" in d)) return undefined;
    out.push([key, d.value as unknown]);
  }
  return out;
}

/** Own data elements of a dense plain Array (only index keys and `length`), `min`..`max` long; never runs an accessor. */
export function plainArray(value: unknown, min: number, max: number): unknown[] | undefined {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return undefined;
  const lengthDesc = Object.getOwnPropertyDescriptor(value, "length");
  const length: unknown = lengthDesc !== undefined && "value" in lengthDesc ? lengthDesc.value : undefined;
  if (typeof length !== "number" || !Number.isInteger(length) || length < min || length > max) return undefined;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== length + 1) return undefined; // every index plus `length`, nothing else, no holes
  const out: unknown[] = new Array<unknown>(length);
  for (const key of keys) {
    if (key === "length") continue;
    if (typeof key !== "string" || !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= length) return undefined;
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (d === undefined || !d.enumerable || !("value" in d)) return undefined;
    out[Number(key)] = d.value as unknown;
  }
  return out;
}

/** Own data string elements of a dense plain Array of 1..max strings. */
export function plainStringArray(value: unknown, max: number): string[] | undefined {
  const items = plainArray(value, 1, max);
  if (items === undefined || !items.every((x) => typeof x === "string")) return undefined;
  return items as string[];
}
