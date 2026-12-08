export function distTag(version: string): "next" | null {
  return version.includes("-") ? "next" : null;
}

if (import.meta.main) {
  const version = process.argv[2];
  if (!version) {
    console.error("usage: bun scripts/dist-tag.ts <version>");
    process.exit(1);
  }
  const tag = distTag(version);
  if (tag) console.log(tag);
}
