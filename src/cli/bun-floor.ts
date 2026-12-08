export type BunFloorVerdict =
  | { kind: "ok" }
  | { kind: "refuse"; code: "bun_too_old"; next: "bun upgrade" };

export function bunFloorVerdict(running: string, floor: string): BunFloorVerdict {
  if (Bun.semver.satisfies(running, floor)) return { kind: "ok" };
  return { kind: "refuse", code: "bun_too_old", next: "bun upgrade" };
}
