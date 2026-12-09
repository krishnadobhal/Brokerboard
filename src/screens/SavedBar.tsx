import { useEffect, useRef, useState } from "react";
import { EmptyState } from "../components/EmptyState";
import { Popover } from "../components/Popover";
import { Button } from "../components/Button";
import { Dropdown, pageZoom } from "../components/Dropdown";
import { bookmarks, queries, type Bookmark } from "../utils/saved";
import { t, useLocale } from "../lib/i18n";
import { toast } from "../lib/toast";


/** Star toggle for the selected message (shown in the detail pane). */
export function BookmarkToggle({ topic, partition, offset }: { topic: string; partition: number; offset: number }) {
  useLocale();
  const hit = bookmarks.use().find((b) => b.topic === topic && b.partition === partition && b.offset === offset);
  return (
    <Button className="justify-self-start" onClick={() => (hit ? bookmarks.remove(hit.id) : bookmarks.add({ name: t("saved.defaultName", { topic, partition, offset }), topic, partition, offset }))}>
      <span aria-hidden="true">{hit ? "★ " : "☆ "}</span>{hit ? t("saved.removeBookmark") : t("saved.bookmark")}
    </Button>
  );
}

/** A button that opens a fixed-position panel (escapes the table box's overflow clipping, like Dropdown's list). */
function MenuButton({ label, children }: { label: string; children: React.ReactNode }) {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!at) return;
    const away = (e: MouseEvent) => {
      if (!btn.current?.contains(e.target as Node) && !panel.current?.contains(e.target as Node)) setAt(null);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setAt(null);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => (document.removeEventListener("mousedown", away), document.removeEventListener("keydown", esc));
  }, [at]);
  const toggle = () => {
    const r = btn.current!.getBoundingClientRect();
    const z = pageZoom();
    setAt(at ? null : { left: r.left / z, top: (r.bottom + 4) / z });
  };
  return (
    <>
      <Button ref={btn} type="button" aria-haspopup="dialog" aria-expanded={!!at} onClick={toggle}>{label}</Button>
      {at && (
        <Popover ref={panel} at={at} label={label}>
          {children}
        </Popover>
      )}
    </>
  );
}

/** Rows of open / rename / delete, shared by bookmarks and saved queries. */
function Items({ items, onOpen, onRename, onRemove, empty }: { items: { id: string; name: string }[]; onOpen: (id: string) => void; onRename: (id: string, name: string) => void; onRemove: (id: string) => void; empty: string }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  if (!items.length) return <EmptyState>{empty}</EmptyState>;
  return (
    <>
      {items.map((x) => (
        <div key={x.id} className="flex items-center gap-[6px]">
          {editing === x.id ? (
            <input
              autoFocus
              className="search flex-1 min-w-0 px-[10px] py-[3px] rounded-pill [border:var(--pill-border)] bg-panel text-text [font:inherit]"
              aria-label={t("saved.rename", { name: x.name })}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => setEditing(null)}
              onKeyDown={(e) => {
                if (e.key === "Escape") return e.stopPropagation(), setEditing(null);
                if (e.key === "Enter") onRename(x.id, draft), setEditing(null);
              }}
            />
          ) : (
            <button type="button" className="flex-1 min-w-0 truncate text-left px-[6px] py-[3px] rounded-[6px] cursor-pointer hover:bg-track" onClick={() => onOpen(x.id)}>{x.name}</button>
          )}
          <Button variant="small" type="button" aria-label={t("saved.rename", { name: x.name })} onMouseDown={(e) => e.preventDefault()} onClick={() => (setDraft(x.name), setEditing(x.id))}>✎</Button>
          <Button variant="small" type="button" aria-label={t("saved.delete", { name: x.name })} onClick={() => onRemove(x.id)}>✕</Button>
        </div>
      ))}
    </>
  );
}

/** Saved-queries dropdown + manager and the bookmarks list; sits in the Messages toolbar beside the filter. */
export default function SavedBar({ filter, setFilter, onOpenBookmark }: { filter: string; setFilter: (f: string) => void; onOpenBookmark: (b: Bookmark) => void }) {
  useLocale();
  const qs = queries.use();
  const bs = bookmarks.use();
  return (
    <>
      {/* value stays "" so picking the same query twice still fires onChange */}
      <Dropdown label={t("saved.pick")} value="" options={[{ value: "", label: t("saved.pick") }, ...qs.map((q) => ({ value: q.id, label: q.name }))]} onChange={(id) => setFilter(qs.find((q) => q.id === id)?.filter ?? filter)} />
      <MenuButton label={t("saved.queries")}>
        <Button type="button" disabled={!filter.trim()} onClick={() => (queries.add({ name: filter.trim(), filter }), toast.success({ title: t("toast.filterSaved") }))}>{t("saved.save")}</Button>
        <Items items={qs} empty={t("saved.noQueries")} onOpen={(id) => setFilter(qs.find((q) => q.id === id)!.filter)} onRename={queries.rename} onRemove={queries.remove} />
      </MenuButton>
      <MenuButton label={t("saved.bookmarks")}>
        <Items items={bs} empty={t("saved.noBookmarks")} onOpen={(id) => onOpenBookmark(bs.find((b) => b.id === id)!)} onRename={bookmarks.rename} onRemove={bookmarks.remove} />
      </MenuButton>
    </>
  );
}
