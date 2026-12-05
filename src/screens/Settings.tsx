import { Dropdown } from "../components/Dropdown";
import { Input } from "../components/Input";
import { Search } from "../components/Search";
import { t, useLocale } from "../lib/i18n";
import { localeChoices, type LocaleKey } from "../locales";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import * as api from "../lib/api";
import licenses from "../licenses.json";
import { getSettings, resetSettings, setSettings, type Settings } from "../lib/settings";
import { isHex, PALETTE_KEYS, PRESET_NAME_KEYS, PRESETS, themeById, type Mode, type Palette, type Theme } from "../utils/themes";

const GROUPS = ["Appearance", "Flow", "Messages", "Data display", "Connection", "Keybindings", "Advanced", "About"] as const;
type Group = (typeof GROUPS)[number];
const GROUP_KEY: Record<Group, LocaleKey> = {
  Appearance: "settings.group.appearance",
  Flow: "settings.group.flow",
  Messages: "settings.group.messages",
  "Data display": "settings.group.dataDisplay",
  Connection: "settings.group.connection",
  Keybindings: "settings.group.keys",
  Advanced: "settings.group.advanced",
  About: "settings.group.about",
};
const BLURB: Record<Group, LocaleKey> = {
  Appearance: "settings.blurb.appearance",
  Flow: "settings.blurb.flow",
  Messages: "settings.blurb.messages",
  "Data display": "settings.blurb.dataDisplay",
  Connection: "settings.blurb.connection",
  Keybindings: "settings.blurb.keys",
  Advanced: "settings.blurb.advanced",
  About: "settings.blurb.about",
};
const NAMES: Record<string, LocaleKey> = { bg: "settings.color.bg", panel: "settings.color.panel", text: "settings.color.text", muted: "settings.color.muted", accent: "settings.color.accent", ok: "settings.color.ok", warn: "settings.color.warn", bad: "settings.color.bad" };

export function SettingsButton() {
  useLocale();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" aria-label={t("settings.title")} onClick={() => setOpen(true)}>
        {t("settings.title")}
      </button>
      {open && <Modal onClose={() => setOpen(false)} />}
    </>
  );
}

const Query = createContext("");

type Set = <K extends keyof Settings>(k: K, v: Settings[K]) => void;

function Modal({ onClose }: { onClose: () => void }) {
  useLocale();
  const [draft, setDraft] = useState<Settings>(getSettings);
  const [group, setGroup] = useState<Group>("Appearance");
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const search = useRef<HTMLInputElement>(null);
  const set: Set = (k, v) => setDraft((d) => ({ ...d, [k]: v }));
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (d.showModal) d.showModal(); // native: inert page, focus trap, Esc, focus return
    else d.setAttribute("open", ""); // jsdom
  }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== "/" || /^(INPUT|TEXTAREA)$/.test((e.target as HTMLElement).tagName)) return;
      e.preventDefault();
      search.current?.focus();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  const save = () => (setSettings(draft), onClose());

  return (
    <dialog
      ref={ref}
      className="s-modal m-auto inset-0 p-0 text-text overscroll-contain max-w-none max-h-none w-[min(1100px,calc(92vw/var(--zoom,1)))] h-[min(860px,calc(90vh/var(--zoom,1)))] rounded-[14px] overflow-hidden bg-bg [border:var(--card-border)] [box-shadow:var(--shadow)] open:flex backdrop:[background:color-mix(in_srgb,#000_45%,transparent)] backdrop:overflow-hidden backdrop:overscroll-contain"
      aria-label={t("settings.title")}
      onCancel={(e) => (e.preventDefault(), onClose())}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <nav className="s-nav w-[220px] flex-none p-[16px_10px] flex flex-col gap-[2px] overflow-auto [@media(max-width:720px)]:w-[150px]" aria-label={t("settings.groupsAria")}>
        <div className="m-[4px_0_20px]">
          <Search ref={search} onChange={setQuery} placeholder={t("settings.search")} hint="/" debounce duration={150} />
        </div>
        {GROUPS.map((g) =>
          g === group ? (
            <button key={g} className="on text-left p-[8px_10px] [border:0] rounded-[8px] [background:none] text-text font-ui text-md font-medium leading-[normal] cursor-pointer [&:hover]:bg-track [&.on]:bg-track [&.on]:font-semibold" aria-current={true} onClick={() => setGroup(g)}>
              {t(GROUP_KEY[g])}
            </button>
          ) : (
            <button key={g} className="text-left p-[8px_10px] [border:0] rounded-[8px] [background:none] text-text font-ui text-md font-medium leading-[normal] cursor-pointer [&:hover]:bg-track [&.on]:bg-track [&.on]:font-semibold" onClick={() => setGroup(g)}>
              {t(GROUP_KEY[g])}
            </button>
          ),
        )}
      </nav>
      <div className="s-main flex-1 min-w-0 flex flex-col bg-panel [border:var(--card-border)] rounded-[12px] overflow-hidden">
        <div className="s-top flex justify-between items-center p-[18px_24px_4px]">
          <h2 className="text-3xl font-semibold">{t("settings.title")}</h2>
          <button className="s-x [border:0] [background:none] text-muted text-4xl cursor-pointer" aria-label={t("settings.close")} onClick={onClose}>
            ×
          </button>
        </div>
        <div className="s-pane flex-1 overflow-auto p-[8px_24px_16px] overscroll-contain">
          <Query.Provider value={q}>
            {(q ? [...GROUPS] : [group]).map((g) => (
              <section key={g} className={q ? "[&:not(:has(.s-row))]:hidden" : undefined}>
                <h3>{t(GROUP_KEY[g])}</h3>
                {!q && <p className="s-blurb text-muted text-sm">{t(BLURB[g])}</p>}
                {g === "Appearance" && <Appearance d={draft} set={(k, v) => (set(k, v), setSettings({ [k]: v }))} />}
                {g === "Flow" && <FlowGroup d={draft} set={set} />}
                {g === "Messages" && <MessagesGroup d={draft} set={set} />}
                {g === "Data display" && <DisplayGroup d={draft} set={set} />}
                {g === "Connection" && <ConnectionGroup d={draft} set={set} />}
                {g === "Keybindings" && <KeysGroup />}
                {g === "Advanced" && <AdvancedGroup d={draft} set={set} onReset={() => (resetSettings(), onClose())} />}
                {g === "About" && <About d={draft} />}
              </section>
            ))}
          </Query.Provider>
        </div>
        {(q || group !== "Appearance") && (
          <div className="s-foot flex justify-end gap-[10px] p-[12px_24px] [border-top:var(--bar-border)]">
            <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" onClick={onClose}>
              {t("settings.cancel")}
            </button>
            <button className="btn s-save px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" onClick={save}>
              {t("settings.saveChanges")}
            </button>
          </div>
        )}
      </div>
    </dialog>
  );
}

type P = { d: Settings; set: Set };

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const q = useContext(Query);
  if (q && !`${label} ${hint ?? ""}`.toLowerCase().includes(q)) return null;
  return (
    <div className="s-row grid grid-cols-[260px_1fr] gap-[24px] p-[20px_0] [border-bottom:var(--bar-border)] items-start last:[border-bottom:0] [@media(max-width:720px)]:grid-cols-[1fr] [@media(max-width:720px)]:gap-[10px]">
      <div>
        <div className="s-label font-semibold text-md">{label}</div>
        {hint && <div className="s-hint text-muted text-sm">{hint}</div>}
      </div>
      <div className="s-ctl">{children}</div>
    </div>
  );
}

function Pick<T extends string | number>({ label, value, opts, onChange }: { label: string; value: T; opts: [T, string][]; onChange: (v: T) => void }) {
  return (
    <Dropdown
      label={label}
      value={String(value)}
      options={opts.map(([v, l]) => ({ value: String(v), label: l }))}
      onChange={(x) => onChange(opts.find(([v]) => String(v) === x)![0])}
    />
  )
}

/** A select of presets plus "Custom", which reveals a number input (`unit` labels it for screen readers). */
function PickCustom({ label, unit, value, opts, min, onChange }: { label: string; unit: string; value: number; opts: [number, string][]; min: number; onChange: (v: number) => void }) {
  useLocale();
  const preset = opts.some(([v]) => v === value);
  const [custom, setCustom] = useState(!preset);
  return (
    <span className="s-custom inline-flex items-center gap-[8px] flex-wrap">
      <Dropdown
        label={label}
        value={custom ? "custom" : String(value)}
        options={[...opts.map(([v, l]) => ({ value: String(v), label: l })), { value: "custom", label: t("settings.custom") }]}
        onChange={(x) => (x === "custom" ? setCustom(true) : (setCustom(false), onChange(Number(x))))}
      />
      {custom && <Input type="number" min={min} aria-label={t("settings.labelWithUnit", { label, unit })} className="w-[96px]" value={value} onChange={(e) => onChange(Number(e.target.value))} />}
      {custom && t("settings.unitSuffix", { unit })}
    </span>
  );
}

function Seg<T extends string | number>({ label, value, opts, onChange }: { label: string; value: T; opts: [T, string][]; onChange: (v: T) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const b = box.current?.querySelector<HTMLElement>("[aria-pressed=true]");
    setPos(b && b.offsetWidth ? { left: b.offsetLeft, width: b.offsetWidth } : null);
  }, [value, opts.length]);
  return (
    <div ref={box} className="s-seg relative inline-flex gap-[2px] p-[3px] rounded-[10px] bg-track" role="group" aria-label={label}>
      {pos && <span aria-hidden="true" className="absolute top-[3px] bottom-[3px] rounded-[7px] bg-accent transition-[left,width] duration-200 ease-out" style={pos} />}
      {opts.map(([v, l]) => (
        <button
          key={String(v)}
          className={`${v === value ? "on text-on-accent font-semibold" : "text-muted hover:text-text"} ${pos ? "" : v === value ? "bg-accent" : ""} relative border-0 bg-transparent px-[14px] py-[5px] rounded-[7px] font-ui text-base leading-[normal] cursor-pointer transition-colors duration-150`}
          aria-pressed={v === value}
          onClick={() => onChange(v)}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

const Switch = ({ label, on, onChange }: { label: string; on: boolean; onChange: (v: boolean) => void }) =>
  on ? (
    <button role="switch" aria-checked={on} aria-label={label} className="s-sw on border-0 relative w-[38px] h-[22px] rounded-[99px] bg-accent [&.on]:[border-color:var(--accent)] cursor-pointer p-0 after:content-[''] after:absolute after:top-[3px] after:left-[3px] after:h-[16px] after:w-[16px] after:rounded-[50%] after:bg-panel after:[box-shadow:var(--knob-shadow)] after:[transition:left_0.15s] [&.on]:after:left-[19px]" onClick={() => onChange(!on)} />
  ) : (
    <button role="switch" aria-checked={on} aria-label={label} className="s-sw border-0 relative w-[38px] h-[22px] rounded-[99px] bg-track cursor-pointer p-0 after:content-[''] after:absolute after:top-[3px] after:left-[3px] after:h-[16px] after:w-[16px] after:rounded-[50%] after:bg-panel after:[box-shadow:var(--knob-shadow)] after:[transition:left_0.15s]" onClick={() => onChange(!on)} />
  );

const Num = ({ label, value, onChange, unit }: { label: string; value: number; onChange: (v: number) => void; unit?: string }) => (
  <span>
    <Input type="number" aria-label={label} className="w-[96px]" value={value} onChange={(e) => onChange(Number(e.target.value))} /> {unit}
  </span>
);

function Preview({ p }: { p: Palette }) {
  return (
    <div className="s-pv h-[76px] rounded-[6px] [border:var(--card-border)] overflow-hidden grid grid-rows-[12px_1fr]" style={{ background: p.bg }}>
      <i className="block" style={{ background: p.panel }} />
      <div className="flex gap-[6px] p-[7px]">
        <em className="flex-1 rounded-[4px] [border:var(--card-border)] p-[6px_5px]" style={{ background: p.panel }}>
          <u className="block h-[4px] rounded-[2px]" style={{ background: p.accent }} />
        </em>
        <em className="flex-1 rounded-[4px] [border:var(--card-border)] p-[6px_5px]" style={{ background: p.panel }}>
          <u className="block h-[4px] rounded-[2px]" style={{ background: p.ok }} />
        </em>
      </div>
    </div>
  );
}

function Card({ on, title, desc, onClick, children }: { on: boolean; title: string; desc?: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      className={
        on
          ? "s-card on relative block text-left p-[6px_6px_10px] [border:2px_solid_var(--accent)] rounded-[10px] [background:none] text-text cursor-pointer after:content-['✓'] after:absolute after:-top-[9px] after:-right-[9px] after:h-[20px] after:w-[20px] after:rounded-[50%] after:grid after:place-items-center after:text-xs after:bg-accent after:text-on-accent after:[border:2px_solid_var(--panel)]"
          : "s-card relative block text-left p-[6px_6px_10px] [border:2px_solid_transparent] rounded-[10px] [background:none] text-text cursor-pointer"
      }
      aria-pressed={on}
      onClick={onClick}
    >
      {children}
      <b className="block text-base">{title}</b>
      {desc && <small className="text-muted text-xs">{desc}</small>}
    </button>
  );
}

function Appearance({ d, set }: P) {
  useLocale();
  const [editing, setEditing] = useState(false);
  const themes = [...PRESETS, ...d.customThemes];
  const cur = themeById(d.theme, d.customThemes);
  return (
    <>
      <Row label={t("settings.appearance.colorScheme")} hint={t("settings.appearance.colorSchemeHint")}>
        <div className="s-cards grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-[16px]">
          <Card on={d.scheme === "system"} title={t("settings.appearance.system")} desc={t("settings.appearance.systemDesc")} onClick={() => set("scheme", "system")}>
            <div className="s-pv split h-[76px] rounded-[6px] [border:var(--card-border)] overflow-hidden grid grid-cols-[1fr_1fr] [&>div]:flex [&>div]:gap-[6px] [&>div]:p-[7px]">
              <Preview p={cur.light} />
              <Preview p={cur.dark} />
            </div>
          </Card>
          <Card on={d.scheme === "light"} title={t("settings.appearance.light")} desc={t("settings.appearance.lightDesc")} onClick={() => set("scheme", "light")}>
            <Preview p={cur.light} />
          </Card>
          <Card on={d.scheme === "dark"} title={t("settings.appearance.dark")} desc={t("settings.appearance.darkDesc")} onClick={() => set("scheme", "dark")}>
            <Preview p={cur.dark} />
          </Card>
        </div>
      </Row>
      <Row label={t("settings.colorTheme")} hint={t("settings.colorThemeHint")}>
        <div className="s-cards grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-[16px]">
          {themes.map((th) => (
            <Card key={th.id} on={d.theme === th.id} title={PRESET_NAME_KEYS[th.id] ? t(PRESET_NAME_KEYS[th.id]) : th.name} onClick={() => set("theme", th.id)}>
              <Preview p={d.scheme === "dark" ? th.dark : th.light} />
            </Card>
          ))}
          <button className="s-add min-h-[108px] [border:2px_dashed_var(--card-hover)] rounded-[10px] [background:none] text-muted font-ui text-base font-normal leading-[normal] cursor-pointer" aria-expanded={editing} onClick={() => setEditing(!editing)}>
            {t("settings.createTheme")}
          </button>
        </div>
        {editing && (
          <Editor
            base={cur}
            onAdd={(t) => {
              set("customThemes", [...d.customThemes, t]);
              set("theme", t.id);
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
          />
        )}
      </Row>
      <Row label={t("settings.animations")} hint={t("settings.animationsHint")}>
        <Switch label={t("settings.animations")} on={d.animations} onChange={(v) => set("animations", v)} />
      </Row>
      <Row label={t("settings.textSize")} hint={t("settings.textSizeHint")}>
        <span className="s-custom inline-flex items-center gap-[8px] flex-wrap">
          <Seg label={t("settings.textSize")} value={d.fontSize} opts={[[12, "S"], [14, "M"], [16, "L"], [18, "XL"]]} onChange={(v) => set("fontSize", v)} />
          <Input type="number" min={10} max={24} aria-label={t("settings.labelWithUnit", { label: t("settings.textSize"), unit: "px" })} className="w-[96px]" value={d.fontSize} onChange={(e) => set("fontSize", Number(e.target.value))} /> px
        </span>
      </Row>
      <Row label={t("settings.interfaceFont")}>
        <Pick label={t("settings.interfaceFont")} value={d.uiFont} opts={[["geist", "Geist"], ["system", t("settings.system")]]} onChange={(v) => set("uiFont", v)} />
      </Row>
      <Row label={t("settings.appearance.language")}>
        <Pick label={t("settings.appearance.language")} value={d.language} opts={[["system", t("settings.language.system")], ...localeChoices.map((c): [string, string] => [c.code, c.label])]} onChange={(v) => set("language", v)} />
      </Row>
      <Row label={t("settings.monoFont")} hint={t("settings.monoFontHint")}>
        <Pick label={t("settings.monoFont")} value={d.monoFont} opts={[["geist-mono", "Geist Mono"], ["consolas", "Consolas"], ["system", t("settings.systemMono")]]} onChange={(v) => set("monoFont", v)} />
      </Row>
    </>
  );
}

function HexField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  useLocale();
  const [typed, setTyped] = useState(value);
  useEffect(() => setTyped(value), [value]);
  return (
    <span className="inline-flex items-center gap-[10px]">
      <span className="relative w-[26px] h-[26px] rounded-full overflow-hidden [box-shadow:inset_0_0_0_1px_var(--muted)]" style={{ background: value }}>
        <input type="color" aria-label={label} className="absolute inset-0 w-full h-full opacity-0 cursor-pointer border-0 p-0" value={value} onChange={(e) => onChange(e.target.value)} />
      </span>
      <input
        aria-label={t("settings.hexAria", { label })}
        className="w-[92px] p-[6px_10px] border-0 rounded-[8px] bg-track text-text font-mono text-sm leading-[normal]"
        value={typed}
        spellCheck={false}
        onChange={(e) => (setTyped(e.target.value), isHex(e.target.value) && onChange(e.target.value))}
        onBlur={() => setTyped(value)}
      />
    </span>
  );
}

/** Floating panel, bottom-right of the Settings dialog. */
function Editor({ base, onAdd, onCancel }: { base: Theme; onAdd: (t: Theme) => void; onCancel: () => void }) {
  useLocale();
  const [name, setName] = useState("My theme");
  const [mode, setMode] = useState<Mode>("light");
  const [pal, setPal] = useState({ light: base.light, dark: base.dark });
  return (
    <div role="group" aria-label={t("settings.newThemeAria")} className="s-editor absolute right-[20px] bottom-[20px] z-10 w-[380px] max-w-[calc(100%_-_40px)] max-h-[calc(100%_-_40px)] flex flex-col rounded-[12px] bg-panel [border:var(--card-border)] [box-shadow:0_12px_40px_rgba(0,0,0,0.35)] dd-pop">
      <div className="flex items-center justify-between p-[12px_16px] [border-bottom:var(--bar-border)]">
        <b className="text-lg">{t("settings.createTheme")}</b>
        <button className="border-0 [background:none] text-muted text-2xl cursor-pointer" aria-label={t("settings.closeEditor")} onClick={onCancel}>×</button>
      </div>
      <div className="flex-1 overflow-auto p-[8px_16px]">
        <div className="flex items-center justify-between py-[8px] text-base">
          {t("settings.themeName")}
          <input aria-label={t("settings.themeName")} className="w-[190px] p-[6px_10px] border-0 rounded-[8px] bg-track text-text font-ui text-base leading-[normal]" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="flex items-center justify-between py-[8px] text-base">
          {t("settings.group.appearance")}
          <Seg label={t("settings.editing")} value={mode} opts={[["light", t("settings.appearance.light")], ["dark", t("settings.appearance.dark")]]} onChange={setMode} />
        </div>
        {PALETTE_KEYS.map((k) => (
          <div key={k} className="flex items-center justify-between py-[7px] text-base text-muted">
            {t(NAMES[k])}
            <HexField label={t("settings.colorAria", { name: t(NAMES[k]), mode: t(mode === "light" ? "settings.modeLight" : "settings.modeDark") })} value={pal[mode][k]} onChange={(v) => setPal({ ...pal, [mode]: { ...pal[mode], [k]: v } })} />
          </div>
        ))}
      </div>
      <div className="flex justify-end gap-[10px] p-[12px_16px] [border-top:var(--bar-border)]">
        <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer" onClick={onCancel}>{t("settings.cancel")}</button>
        <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer bg-accent text-on-accent border-0" onClick={() => onAdd({ id: `custom-${Date.now().toString(36)}`, name: name.trim() || t("settings.myTheme"), light: pal.light, dark: pal.dark })}>{t("settings.createTheme")}</button>
      </div>
    </div>
  );
}

const PANEL = "absolute right-[20px] bottom-[20px] z-10 w-[380px] max-w-[calc(100%_-_40px)] max-h-[calc(100%_-_40px)] flex flex-col rounded-[12px] bg-panel [border:var(--card-border)] [box-shadow:0_12px_40px_rgba(0,0,0,0.35)] dd-pop";

function Panel({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div role="group" aria-label={title} className={PANEL}>
      <div className="flex items-center justify-between p-[12px_16px] [border-bottom:var(--bar-border)]">
        <b className="text-lg">{title}</b>
        <button className="border-0 [background:none] text-muted text-2xl cursor-pointer" aria-label={t("settings.close")} onClick={onClose}>×</button>
      </div>
      <div className="flex-1 overflow-auto p-[12px_16px] text-base">{children}</div>
    </div>
  );
}

const POLICY: LocaleKey[] = ["settings.policy.1", "settings.policy.2", "settings.policy.3", "settings.policy.4", "settings.policy.5", "settings.policy.6"];

const KEYS: [string, LocaleKey][] = [
  ["Ctrl+Shift+F", "settings.keys.fps"],
  ["Enter / Space", "settings.keys.openMessage"],
  ["↑ ↓ Home End", "settings.keys.dropdownMove"],
  ["Enter / Space", "settings.keys.dropdownPick"],
  ["Esc", "settings.keys.dropdownClose"],
];
// ponytail: read-only list; the app has no remappable shortcuts yet, add editing when it does.
const KeysGroup = () => (
  <>
    {KEYS.map(([keys, label]) => (
      <Row key={label} label={t(label)}>
        <kbd className="font-mono text-sm px-[8px] py-[3px] rounded-[6px] bg-track text-text">{keys}</kbd>
      </Row>
    ))}
  </>
);

const FlowGroup = ({ d, set }: P) => {
  useLocale();
  return (
  <>
    <Row label={t("settings.pollInterval")} hint={t("settings.pollIntervalHint")}>
      <PickCustom label={t("settings.pollInterval")} unit="seconds" min={1} value={d.pollSec} opts={[[1, t("settings.poll.one")], [2, t("settings.poll.two")], [5, t("settings.poll.five")], [10, t("settings.poll.ten")], [0, t("settings.poll.off")]]} onChange={(v) => set("pollSec", v)} />
    </Row>
    <Row label={t("settings.hideInternal")} hint={t("settings.hideInternalHint")}>
      <Switch label={t("settings.hideInternal")} on={d.hideInternal} onChange={(v) => set("hideInternal", v)} />
    </Row>
    <Row label={t("settings.greenBelow")} hint={t("settings.greenBelowHint")}>
      <Num label={t("settings.greenBelow")} value={d.lagWarn} unit="messages" onChange={(v) => set("lagWarn", v)} />
    </Row>
    <Row label={t("settings.redAbove")} hint={t("settings.redAboveHint")}>
      <Num label={t("settings.redAbove")} value={d.lagBad} unit="messages" onChange={(v) => set("lagBad", v)} />
    </Row>
  </>
  );
};

const MessagesGroup = ({ d, set }: P) => {
  useLocale();
  return (
  <>
    <Row label={t("settings.pageSize")} hint={t("settings.pageSizeHint")}>
      <Pick label={t("settings.pageSize")} value={d.pageSize} opts={[100, 200, 300, 500].map((n): [number, string] => [n, String(n)])} onChange={(v) => set("pageSize", v)} />
    </Row>
    <Row label={t("settings.maxRows")} hint={t("settings.maxRowsHint")}>
      <Pick label={t("settings.maxRows")} value={d.maxRows} opts={[500, 1000, 2000, 5000].map((n): [number, string] => [n, String(n)])} onChange={(v) => set("maxRows", v)} />
    </Row>
    <Row label={t("settings.startAt")} hint={t("settings.startAtHint")}>
      <span>
        <Pick label={t("settings.startAt")} value={d.startAt} opts={[["latest", t("settings.start.latest")], ["earliest", t("settings.start.earliest")], ["last", t("settings.start.last")]]} onChange={(v) => set("startAt", v)} />{" "}
        {d.startAt === "last" && <Num label={t("settings.lastNRows")} value={d.startN} onChange={(v) => set("startN", v)} />}
      </span>
    </Row>
    <Row label={t("settings.rememberLast")} hint={t("settings.rememberLastHint")}>
      <Switch label={t("settings.rememberLast")} on={d.rememberLast} onChange={(v) => set("rememberLast", v)} />
    </Row>
    <Row label={t("settings.liveTail")}>
      <PickCustom label={t("settings.liveTail")} unit="ms" min={250} value={d.tailMs} opts={[[500, "0.5 s"], [1000, "1 s"], [2000, "2 s"], [5000, "5 s"]]} onChange={(v) => set("tailMs", v)} />
    </Row>
    <Row label={t("settings.rowsPerTick")} hint={t("settings.rowsPerTickHint")}>
      <Num label={t("settings.rowsPerTick")} value={d.tailRows} unit="rows" onChange={(v) => set("tailRows", v)} />
    </Row>
    <Row label={t("settings.exportFormat")} hint={t("settings.exportFormatHint")}>
      <Seg label={t("settings.exportFormat")} value={d.exportFormat} opts={[["json", "JSON"], ["csv", "CSV"]]} onChange={(v) => set("exportFormat", v)} />
    </Row>
  </>
  );
};

const DisplayGroup = ({ d, set }: P) => {
  useLocale();
  return (
  <>
    <Row label={t("settings.timeFormat")}>
      <Seg label={t("settings.timeFormat")} value={d.timeFormat} opts={[["local", t("settings.time.local")], ["utc", "UTC"], ["relative", t("settings.time.relative")]]} onChange={(v) => set("timeFormat", v)} />
    </Row>
    <Row label={t("settings.valueRender")}>
      <Seg label={t("settings.valueRender")} value={d.valueView} opts={[["auto", t("settings.value.auto")], ["json", "JSON"], ["hex", t("settings.value.hex")], ["raw", t("settings.value.raw")]]} onChange={(v) => set("valueView", v)} />
    </Row>
    <Row label={t("settings.binaryAs")} hint={t("settings.binaryAsHint")}>
      <Seg label={t("settings.binaryAs")} value={d.binaryAs} opts={[["base64", "Base64"], ["utf8", "UTF-8"]]} onChange={(v) => set("binaryAs", v)} />
    </Row>
  </>
  );
};

function ConnectionGroup({ d, set }: P) {
  useLocale();
  const [clusters, setClusters] = useState<{ id: string; name: string }[]>([]);
  const [ask, setAsk] = useState(false);
  const [note, setNote] = useState("");
  useEffect(() => {
    Promise.resolve(api.listClusters()).then((c) => Array.isArray(c) && setClusters(c), () => { });
  }, []);
  const clear = () =>
    api.clearPasswords().then(
      (n) => setNote(n === 1 ? t("settings.clearedOne", { n }) : t("settings.clearedOther", { n })),
      (e) => setNote(String(e)),
    );
  return (
    <>
      <Row label={t("settings.requestTimeout")} hint={t("settings.requestTimeoutHint")}>
        <Num label={t("settings.requestTimeout")} value={d.requestTimeoutSec} unit="seconds" onChange={(v) => set("requestTimeoutSec", v)} />
      </Row>
      <Row label={t("settings.connectTimeout")} hint={t("settings.connectTimeoutHint")}>
        <Num label={t("settings.connectTimeout")} value={d.connectTimeoutSec} unit="seconds" onChange={(v) => set("connectTimeoutSec", v)} />
      </Row>
      <Row label={t("settings.connectOnLaunch")}>
        <Pick label={t("settings.connectOnLaunch")} value={d.autoConnect} opts={[["", t("settings.connect.never")], ["last", t("settings.connect.lastUsed")], ...clusters.map((c): [string, string] => [c.id, c.name])]} onChange={(v) => set("autoConnect", v)} />
      </Row>
      <Row label={t("settings.readOnlyBadge")} hint={t("settings.readOnlyBadgeHint")}>
        <Switch label={t("settings.readOnlyBadge")} on={d.readOnlyBadge} onChange={(v) => set("readOnlyBadge", v)} />
      </Row>
      <Row label={t("settings.savedPasswords")} hint={t("settings.savedPasswordsHint")}>
        {ask ? (
          <span className="s-confirm inline-flex gap-[8px]">
            <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:1px_solid_var(--bad)] bg-panel text-bad" onClick={() => (setAsk(false), clear())}>
              {t("settings.confirmClear")}
            </button>
            <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" onClick={() => setAsk(false)}>
              {t("settings.keep")}
            </button>
          </span>
        ) : (
          <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:1px_solid_var(--bad)] bg-panel text-bad" onClick={() => setAsk(true)}>
            {t("settings.clearPasswords")}
          </button>
        )}
        {note && <p className="s-hint text-muted text-sm" role="status">{note}</p>}
      </Row>
    </>
  );
}

function AdvancedGroup({ d, set, onReset }: P & { onReset: () => void }) {
  useLocale();
  const [ask, setAsk] = useState(false);
  return (
    <>
      <Row label={t("settings.fpsOverlay")} hint={t("settings.fpsOverlayHint")}>
        <Switch label={t("settings.fpsOverlay")} on={d.fpsOverlay} onChange={(v) => set("fpsOverlay", v)} />
      </Row>
      <Row label={t("settings.resetAll")} hint={t("settings.resetAllHint")}>
        {ask ? (
          <span className="s-confirm inline-flex gap-[8px]">
            <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:1px_solid_var(--bad)] bg-panel text-bad" onClick={onReset}>
              {t("settings.confirmReset")}
            </button>
            <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" onClick={() => setAsk(false)}>
              {t("settings.keep")}
            </button>
          </span>
        ) : (
          <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:1px_solid_var(--bad)] bg-panel text-bad" onClick={() => setAsk(true)}>
            {t("settings.resetAll")}
          </button>
        )}
      </Row>
    </>
  );
}

function About({ d }: { d: Settings }) {
  useLocale();
  const [version, setVersion] = useState("…");
  const [dir, setDir] = useState("");
  const [copied, setCopied] = useState(false);
  const [panel, setPanel] = useState<"policy" | "licenses" | null>(null);
  useEffect(() => {
    import("@tauri-apps/api/app").then((m) => m.getVersion()).then(setVersion, () => setVersion(t("settings.devVersion")));
    import("@tauri-apps/api/path").then((m) => m.appDataDir()).then((p) => setDir(String(p ?? "")), () => { });
  }, []);
  const copy = () => {
    const { customThemes, ...rest } = d;
    const text = `Brokerboard ${version}\n${navigator.userAgent}\nsettings: ${JSON.stringify({ ...rest, customThemes: customThemes.length })}`;
    navigator.clipboard.writeText(text).then(() => setCopied(true), () => { });
  };
  return (
    <>
      <Row label={t("settings.about.version")}>
        <span className="s-mono font-mono text-sm leading-[normal] font-normal text-muted [overflow-wrap:anywhere]">{version}</span>
      </Row>
      {dir && (
        <Row label={t("settings.about.dataFolder")} hint={t("settings.about.dataFolderHint")}>
          <span className="s-mono font-mono text-sm leading-[normal] font-normal text-muted [overflow-wrap:anywhere]">{dir}</span>
        </Row>
      )}
      <Row label={t("settings.about.diagnostics")} hint={t("settings.about.diagnosticsHint")}>
        <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" onClick={copy}>
          {t("settings.about.copyDiagnostics")}
        </button>
        {copied && <p className="s-hint text-muted text-sm" role="status">{t("settings.about.copied")}</p>}
      </Row>
      <Row label={t("settings.about.privacyPolicy")} hint={t("settings.about.privacyPolicyHint")}>
        <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] [border:var(--pill-border)] bg-panel text-text border-0" onClick={() => setPanel("policy")}>{t("settings.about.viewPrivacyPolicy")}</button>
      </Row>
      <Row label={t("settings.about.licenses")} hint={t("settings.about.licensesHint")}>
        <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] [border:var(--pill-border)] bg-panel text-text border-0" onClick={() => setPanel("licenses")}>{t("settings.about.viewLicenses")}</button>
      </Row>
      {panel === "policy" && (
        <Panel title={t("settings.about.privacyPolicy")} onClose={() => setPanel(null)}>
          {POLICY.map((k) => <p key={k} className="mb-[10px]">{t(k)}</p>)}
        </Panel>
      )}
      {panel === "licenses" && (
        <Panel title={t("settings.about.licenses")} onClose={() => setPanel(null)}>
          {licenses.map((l) => (
            <div key={l.name + l.version} className="flex justify-between gap-[12px] py-[3px]">
              <span><span>{l.name}</span> <span className="text-muted">{l.version}</span></span>
              <span className="text-muted text-right">{l.license}</span>
            </div>
          ))}
        </Panel>
      )}
    </>
  );
}
