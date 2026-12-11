// Brief 1's dashboard picked its page by the address's #fragment. Since
// brief 5 each page has a path (D106); a bookmark to an old one opens its
// page. Null for any other fragment, which is left alone.
const OLD_ADDRESSES: Readonly<Record<string, string>> = {
  "#people": "/people",
  "#account": "/you",
};

export const addressForHash = (hash: string): string | null =>
  OLD_ADDRESSES[hash] ?? null;
