type ClassValue = string | false | null | undefined | Record<string, boolean>;

/** Joins class names. ponytail: no Tailwind conflict merging, the last class does not win; add tailwind-merge if overrides need it. */
export function cn(...inputs: ClassValue[]): string {
  return inputs
    .flatMap((v) => (v && typeof v === "object" ? Object.keys(v).filter((k) => v[k]) : v || []))
    .join(" ");
}
