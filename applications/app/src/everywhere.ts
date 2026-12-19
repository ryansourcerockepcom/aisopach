// Find anything, across every project: other projects, their fields and leases, and their wells, so any well in the
// portfolio is one search away from any screen. Each project's book is read once per change of the project list.
import { type ProjectIndex, readBook } from "./projects.ts";
import type { PaletteItem } from "./search.ts";

/** Where to land in a project: a screen, a field or lease in the tree, or a well. */
export interface Jump {
  tab?: string;
  sub?: string;
  open?: string;
}

export function everywhere(kv: Pick<Storage, "getItem">, ix: ProjectIndex, except: string | null, jump: (projectId: string, to: Jump) => void): PaletteItem[] {
  const out: PaletteItem[] = [];
  for (const p of ix.list) {
    if (p.id === except) continue;
    out.push({
      id: `project:${p.id}`,
      group: "Project",
      label: `Open project ${p.name}`,
      hint: [`${p.summary?.wells ?? p.wells} wells`, p.standard, p.currency].filter(Boolean).join(" · "),
      run: () => jump(p.id, {}),
    });
    const b = readBook(kv as Storage, p.id);
    if (!b) continue;
    for (const f of b.fields ?? [])
      out.push({ id: `pf:${p.id}:${f.id}`, group: "Field", label: f.name, hint: `Field in ${p.name}`, run: () => jump(p.id, { tab: "assets", sub: `field:${f.id}` }) });
    for (const l of b.leases ?? [])
      out.push({ id: `pl:${p.id}:${l.id}`, group: "Lease", label: l.name, hint: `Lease in ${p.name}`, run: () => jump(p.id, { tab: "assets", sub: `lease:${l.id}` }) });
    for (const c of b.cases ?? [])
      out.push({
        id: `pw:${p.id}:${c.id}`,
        group: "Well",
        label: c.name,
        hint: [p.name, c.category, c.api, c.field, c.lease].filter(Boolean).join(" · "),
        run: () => jump(p.id, { tab: "cases", open: c.id }),
      });
  }
  return out;
}
