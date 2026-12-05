import { Dropdown } from "../Dropdown";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import * as api from "../api";
import licenses from "../licenses.json";
import { getSettings, resetSettings, setSettings, type Settings } from "../settings";
import { isHex, PALETTE_KEYS, PRESETS, themeById, type Mode, type Palette, type Theme } from "../themes";

const GROUPS = ["Appearance", "Flow", "Messages", "Data display", "Connection", "Advanced", "About"] as const;
type Group = (typeof GROUPS)[number];
const BLURB: Record<Group, string> = {
  Appearance: "Colour scheme, theme, motion and text. Changes apply instantly.",
  Flow: "How the topic and group diagram refreshes and colours lag.",
  Messages: "How partitions load, tail and export.",
  "Data display": "How times, keys and values are shown.",
  Connection: "Timeouts, startup and saved credentials.",
  Advanced: "Diagnostics and resetting.",
  About: "Version and diagnostics.",
};
const NAMES: Record<string, string> = { bg: "Background", panel: "Panel", text: "Text", muted: "Muted", accent: "Accent", ok: "OK", warn: "Warn", bad: "Bad" };

export function SettingsButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" aria-label="Settings" onClick={() => setOpen(true)}>
        Settings
      </button>
      {open && <Modal onClose={() => setOpen(false)} />}
    </>
  );
}

type Set = <K extends keyof Settings>(k: K, v: Settings[K]) => void;

function Modal({ onClose }: { onClose: () => void }) {
  const [draft, setDraft] = useState<Settings>(getSettings);
  const [group, setGroup] = useState<Group>("Appearance");
  const set: Set = (k, v) => setDraft((d) => ({ ...d, [k]: v }));
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (d.showModal) d.showModal(); // native: inert page, focus trap, Esc, focus return
    else d.setAttribute("open", ""); // jsdom
  }, []);
  const save = () => (setSettings(draft), onClose());

  return (
    <dialog
      ref={ref}
      className="s-modal m-auto inset-0 p-0 text-text overscroll-contain max-w-none max-h-none w-[min(1100px,92vw)] h-[min(860px,90vh)] rounded-[14px] overflow-hidden bg-bg [border:var(--card-border)] [box-shadow:var(--shadow)] open:flex backdrop:[background:color-mix(in_srgb,#000_45%,transparent)] backdrop:overflow-hidden backdrop:overscroll-contain"
      aria-label="Settings"
      onCancel={(e) => (e.preventDefault(), onClose())}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <nav className="s-nav w-[220px] flex-none p-[16px_10px] flex flex-col gap-[2px] overflow-auto [@media(max-width:720px)]:w-[150px]" aria-label="Settings groups">
        <div className="s-logo font-bold p-[4px_10px_14px]">Kafka Visualizer</div>
        <small className="p-[6px_10px] text-muted">Settings</small>
        {GROUPS.map((g) =>
          g === group ? (
            <button key={g} className="on text-left p-[8px_10px] [border:0] rounded-[8px] [background:none] text-text font-ui text-md font-medium leading-[normal] cursor-pointer [&:hover]:bg-track [&.on]:bg-track [&.on]:font-semibold" aria-current={true} onClick={() => setGroup(g)}>
              {g}
            </button>
          ) : (
            <button key={g} className="text-left p-[8px_10px] [border:0] rounded-[8px] [background:none] text-text font-ui text-md font-medium leading-[normal] cursor-pointer [&:hover]:bg-track [&.on]:bg-track [&.on]:font-semibold" onClick={() => setGroup(g)}>
              {g}
            </button>
          ),
        )}
      </nav>
      <div className="s-main flex-1 min-w-0 flex flex-col bg-panel [border:var(--card-border)] rounded-[12px] overflow-hidden">
        <div className="s-top flex justify-between items-center p-[18px_24px_4px]">
          <h2 className="text-3xl font-semibold">Settings</h2>
          <button className="s-x [border:0] [background:none] text-muted text-4xl cursor-pointer" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="s-pane flex-1 overflow-auto p-[8px_24px_16px] overscroll-contain">
          <h3>{group}</h3>
          <p className="s-blurb text-muted text-sm">{BLURB[group]}</p>
          {group === "Appearance" && <Appearance d={draft} set={(k, v) => (set(k, v), setSettings({ [k]: v }))} />}
          {group === "Flow" && <FlowGroup d={draft} set={set} />}
          {group === "Messages" && <MessagesGroup d={draft} set={set} />}
          {group === "Data display" && <DisplayGroup d={draft} set={set} />}
          {group === "Connection" && <ConnectionGroup d={draft} set={set} />}
          {group === "Advanced" && <AdvancedGroup d={draft} set={set} onReset={() => (resetSettings(), onClose())} />}
          {group === "About" && <About d={draft} />}
        </div>
        {group !== "Appearance" && (
          <div className="s-foot flex justify-end gap-[10px] p-[12px_24px] [border-top:var(--bar-border)]">
            <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" onClick={onClose}>
              Cancel
            </button>
            <button className="btn s-save px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" onClick={save}>
              Save changes
            </button>
          </div>
        )}
      </div>
    </dialog>
  );
}

type P = { d: Settings; set: Set };

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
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
  const preset = opts.some(([v]) => v === value);
  const [custom, setCustom] = useState(!preset);
  return (
    <span className="s-custom inline-flex items-center gap-[8px] flex-wrap">
      <Dropdown
        label={label}
        value={custom ? "custom" : String(value)}
        options={[...opts.map(([v, l]) => ({ value: String(v), label: l })), { value: "custom", label: "Custom" }]}
        onChange={(x) => (x === "custom" ? setCustom(true) : (setCustom(false), onChange(Number(x))))}
      />
      {custom && <input type="number" min={min} aria-label={`${label} (${unit})`} className="w-[96px] p-[6px_10px] border-0 rounded-[8px] bg-track text-text font-ui text-base font-normal leading-[normal]" value={value} onChange={(e) => onChange(Number(e.target.value))} />}
      {custom && ` ${unit}`}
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
    <input type="number" aria-label={label} className="w-[96px] p-[6px_10px] border-0 rounded-[8px] bg-track text-text font-ui text-base font-normal leading-[normal]" value={value} onChange={(e) => onChange(Number(e.target.value))} /> {unit}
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
  const [editing, setEditing] = useState(false);
  const themes = [...PRESETS, ...d.customThemes];
  const cur = themeById(d.theme, d.customThemes);
  return (
    <>
      <Row label="Color scheme" hint="Choose how the app looks.">
        <div className="s-cards grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-[16px]">
          <Card on={d.scheme === "system"} title="System" desc="Follow your OS." onClick={() => set("scheme", "system")}>
            <div className="s-pv split h-[76px] rounded-[6px] [border:var(--card-border)] overflow-hidden grid grid-cols-[1fr_1fr] [&>div]:flex [&>div]:gap-[6px] [&>div]:p-[7px]">
              <Preview p={cur.light} />
              <Preview p={cur.dark} />
            </div>
          </Card>
          <Card on={d.scheme === "light"} title="Light" desc="Bright and clean." onClick={() => set("scheme", "light")}>
            <Preview p={cur.light} />
          </Card>
          <Card on={d.scheme === "dark"} title="Dark" desc="Easy on the eyes." onClick={() => set("scheme", "dark")}>
            <Preview p={cur.dark} />
          </Card>
        </div>
      </Row>
      <Row label="Color theme" hint="Pick a palette or create your own.">
        <div className="s-cards grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-[16px]">
          {themes.map((t) => (
            <Card key={t.id} on={d.theme === t.id} title={t.name} onClick={() => set("theme", t.id)}>
              <Preview p={d.scheme === "dark" ? t.dark : t.light} />
            </Card>
          ))}
          <button className="s-add min-h-[108px] [border:2px_dashed_var(--card-hover)] rounded-[10px] [background:none] text-muted font-ui text-base font-normal leading-[normal] cursor-pointer" aria-expanded={editing} onClick={() => setEditing(!editing)}>
            Create theme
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
      <Row label="Enable animations" hint="Card expand, hover, pulsing live dot.">
        <Switch label="Enable animations" on={d.animations} onChange={(v) => set("animations", v)} />
      </Row>
      <Row label="Text size" hint="Scales the whole app.">
        <span className="s-custom inline-flex items-center gap-[8px] flex-wrap">
          <Seg label="Text size" value={d.fontSize} opts={[[12, "S"], [14, "M"], [16, "L"], [18, "XL"]]} onChange={(v) => set("fontSize", v)} />
          <input type="number" min={10} max={24} aria-label="Text size (px)" className="w-[96px] p-[6px_10px] border-0 rounded-[8px] bg-track text-text font-ui text-base font-normal leading-[normal]" value={d.fontSize} onChange={(e) => set("fontSize", Number(e.target.value))} /> px
        </span>
      </Row>
      <Row label="Interface font">
        <Pick label="Interface font" value={d.uiFont} opts={[["geist", "Geist"], ["system", "System"]]} onChange={(v) => set("uiFont", v)} />
      </Row>
      <Row label="Monospace font" hint="Offsets, keys and values.">
        <Pick label="Monospace font" value={d.monoFont} opts={[["geist-mono", "Geist Mono"], ["consolas", "Consolas"], ["system", "System mono"]]} onChange={(v) => set("monoFont", v)} />
      </Row>
    </>
  );
}

function HexField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [t, setT] = useState(value);
  useEffect(() => setT(value), [value]);
  return (
    <span className="inline-flex items-center gap-[10px]">
      <span className="relative w-[26px] h-[26px] rounded-full overflow-hidden [box-shadow:inset_0_0_0_1px_var(--muted)]" style={{ background: value }}>
        <input type="color" aria-label={label} className="absolute inset-0 w-full h-full opacity-0 cursor-pointer border-0 p-0" value={value} onChange={(e) => onChange(e.target.value)} />
      </span>
      <input
        aria-label={`${label} hex`}
        className="w-[92px] p-[6px_10px] border-0 rounded-[8px] bg-track text-text font-mono text-sm leading-[normal]"
        value={t}
        spellCheck={false}
        onChange={(e) => (setT(e.target.value), isHex(e.target.value) && onChange(e.target.value))}
        onBlur={() => setT(value)}
      />
    </span>
  );
}

/** Floating panel, bottom-right of the Settings dialog. */
function Editor({ base, onAdd, onCancel }: { base: Theme; onAdd: (t: Theme) => void; onCancel: () => void }) {
  const [name, setName] = useState("My theme");
  const [mode, setMode] = useState<Mode>("light");
  const [pal, setPal] = useState({ light: base.light, dark: base.dark });
  return (
    <div role="group" aria-label="New theme" className="s-editor absolute right-[20px] bottom-[20px] z-10 w-[380px] max-w-[calc(100%_-_40px)] max-h-[calc(100%_-_40px)] flex flex-col rounded-[12px] bg-panel [border:var(--card-border)] [box-shadow:0_12px_40px_rgba(0,0,0,0.35)] dd-pop">
      <div className="flex items-center justify-between p-[12px_16px] [border-bottom:var(--bar-border)]">
        <b className="text-lg">Create theme</b>
        <button className="border-0 [background:none] text-muted text-2xl cursor-pointer" aria-label="Close editor" onClick={onCancel}>×</button>
      </div>
      <div className="flex-1 overflow-auto p-[8px_16px]">
        <div className="flex items-center justify-between py-[8px] text-base">
          Theme name
          <input aria-label="Theme name" className="w-[190px] p-[6px_10px] border-0 rounded-[8px] bg-track text-text font-ui text-base leading-[normal]" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="flex items-center justify-between py-[8px] text-base">
          Appearance
          <Seg label="Editing" value={mode} opts={[["light", "Light"], ["dark", "Dark"]]} onChange={setMode} />
        </div>
        {PALETTE_KEYS.map((k) => (
          <div key={k} className="flex items-center justify-between py-[7px] text-base text-muted">
            {NAMES[k]}
            <HexField label={`${NAMES[k]} (${mode})`} value={pal[mode][k]} onChange={(v) => setPal({ ...pal, [mode]: { ...pal[mode], [k]: v } })} />
          </div>
        ))}
      </div>
      <div className="flex justify-end gap-[10px] p-[12px_16px] [border-top:var(--bar-border)]">
        <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer" onClick={onCancel}>Cancel</button>
        <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer bg-accent text-on-accent border-0" onClick={() => onAdd({ id: `custom-${Date.now().toString(36)}`, name: name.trim() || "My theme", light: pal.light, dark: pal.dark })}>Create theme</button>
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
        <button className="border-0 [background:none] text-muted text-2xl cursor-pointer" aria-label="Close" onClick={onClose}>×</button>
      </div>
      <div className="flex-1 overflow-auto p-[12px_16px] text-base">{children}</div>
    </div>
  );
}

const POLICY = [
  "Kafka Visualizer is a personal-use app. It is not built, supported or licensed for enterprise or organisational use, and it has no accounts, admin controls or central data collection.",
  "Kafka Visualizer collects no analytics, telemetry or crash reports.",
  "Cluster settings and preferences are stored in the app data folder on this device. Passwords are stored only in your operating system keychain. None of this ever leaves your machine except as described below.",
  "The app connects only to the Kafka brokers you configure. Messages you read are shown on screen and are not stored or sent anywhere else. The app never writes to Kafka.",
  "The app does not currently check for updates. If update checks are added, they will request the latest version number only and send no personal data.",
  "Diagnostics are copied to your clipboard only when you press Copy diagnostics. They contain the version, OS and settings, never passwords.",
];

const FlowGroup = ({ d, set }: P) => (
  <>
    <Row label="Poll interval" hint="How often the diagram refreshes.">
      <PickCustom label="Poll interval" unit="seconds" min={1} value={d.pollSec} opts={[[1, "1 second"], [2, "2 seconds"], [5, "5 seconds"], [10, "10 seconds"], [0, "Off (manual refresh)"]]} onChange={(v) => set("pollSec", v)} />
    </Row>
    <Row label="Hide internal topics" hint="Hides __consumer_offsets and similar.">
      <Switch label="Hide internal topics" on={d.hideInternal} onChange={(v) => set("hideInternal", v)} />
    </Row>
    <Row label="Green below" hint="Groups under this lag count as caught up.">
      <Num label="Green below" value={d.lagWarn} unit="messages" onChange={(v) => set("lagWarn", v)} />
    </Row>
    <Row label="Red above" hint="Between the two is behind; above is backed up.">
      <Num label="Red above" value={d.lagBad} unit="messages" onChange={(v) => set("lagBad", v)} />
    </Row>
  </>
);

const MessagesGroup = ({ d, set }: P) => (
  <>
    <Row label="Page size" hint="Rows loaded per page.">
      <Pick label="Page size" value={d.pageSize} opts={[100, 200, 300, 500].map((n): [number, string] => [n, String(n)])} onChange={(v) => set("pageSize", v)} />
    </Row>
    <Row label="Max rows kept" hint="Older rows drop while tailing.">
      <Pick label="Max rows kept" value={d.maxRows} opts={[500, 1000, 2000, 5000].map((n): [number, string] => [n, String(n)])} onChange={(v) => set("maxRows", v)} />
    </Row>
    <Row label="Default start position" hint="Where a partition opens.">
      <span>
        <Pick label="Default start position" value={d.startAt} opts={[["latest", "Latest"], ["earliest", "Earliest"], ["last", "Last N"]]} onChange={(v) => set("startAt", v)} />{" "}
        {d.startAt === "last" && <Num label="Last N rows" value={d.startN} onChange={(v) => set("startN", v)} />}
      </span>
    </Row>
    <Row label="Remember last topic and partition" hint="Reopen where you left off.">
      <Switch label="Remember last topic and partition" on={d.rememberLast} onChange={(v) => set("rememberLast", v)} />
    </Row>
    <Row label="Live tail interval">
      <PickCustom label="Live tail interval" unit="ms" min={250} value={d.tailMs} opts={[[500, "0.5 s"], [1000, "1 s"], [2000, "2 s"], [5000, "5 s"]]} onChange={(v) => set("tailMs", v)} />
    </Row>
    <Row label="Rows per tick" hint="Upper bound per refresh.">
      <Num label="Rows per tick" value={d.tailRows} unit="rows" onChange={(v) => set("tailRows", v)} />
    </Row>
    <Row label="Export format" hint="Used by the Export button.">
      <Seg label="Export format" value={d.exportFormat} opts={[["json", "JSON"], ["csv", "CSV"]]} onChange={(v) => set("exportFormat", v)} />
    </Row>
  </>
);

const DisplayGroup = ({ d, set }: P) => (
  <>
    <Row label="Time format">
      <Seg label="Time format" value={d.timeFormat} opts={[["local", "Local"], ["utc", "UTC"], ["relative", "Relative"]]} onChange={(v) => set("timeFormat", v)} />
    </Row>
    <Row label="Key and value rendering">
      <Seg label="Key and value rendering" value={d.valueView} opts={[["auto", "Auto"], ["json", "JSON"], ["hex", "Hex"], ["raw", "Raw"]]} onChange={(v) => set("valueView", v)} />
    </Row>
    <Row label="Binary values as" hint="For payloads that are not text.">
      <Seg label="Binary values as" value={d.binaryAs} opts={[["base64", "Base64"], ["utf8", "UTF-8"]]} onChange={(v) => set("binaryAs", v)} />
    </Row>
  </>
);

function ConnectionGroup({ d, set }: P) {
  const [clusters, setClusters] = useState<{ id: string; name: string }[]>([]);
  const [ask, setAsk] = useState(false);
  const [note, setNote] = useState("");
  useEffect(() => {
    Promise.resolve(api.listClusters()).then((c) => Array.isArray(c) && setClusters(c), () => { });
  }, []);
  const clear = () =>
    api.clearPasswords().then(
      (n) => setNote(`Cleared ${n} saved password${n === 1 ? "" : "s"}.`),
      (e) => setNote(String(e)),
    );
  return (
    <>
      <Row label="Request timeout" hint="Metadata and offset lookups. Applies on next connect.">
        <Num label="Request timeout" value={d.requestTimeoutSec} unit="seconds" onChange={(v) => set("requestTimeoutSec", v)} />
      </Row>
      <Row label="Connect timeout" hint="Reaching a broker. Applies on next connect.">
        <Num label="Connect timeout" value={d.connectTimeoutSec} unit="seconds" onChange={(v) => set("connectTimeoutSec", v)} />
      </Row>
      <Row label="Connect on launch">
        <Pick label="Connect on launch" value={d.autoConnect} opts={[["", "Never"], ["last", "Last used cluster"], ...clusters.map((c): [string, string] => [c.id, c.name])]} onChange={(v) => set("autoConnect", v)} />
      </Row>
      <Row label="Read-only badge" hint="Shows that this app never writes to Kafka.">
        <Switch label="Read-only badge" on={d.readOnlyBadge} onChange={(v) => set("readOnlyBadge", v)} />
      </Row>
      <Row label="Saved passwords" hint="Removes every password from the OS keychain. Clusters stay.">
        {ask ? (
          <span className="s-confirm inline-flex gap-[8px]">
            <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:1px_solid_var(--bad)] bg-panel text-bad" onClick={() => (setAsk(false), clear())}>
              Confirm clear
            </button>
            <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" onClick={() => setAsk(false)}>
              Keep
            </button>
          </span>
        ) : (
          <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:1px_solid_var(--bad)] bg-panel text-bad" onClick={() => setAsk(true)}>
            Clear saved passwords
          </button>
        )}
        {note && <p className="s-hint text-muted text-sm" role="status">{note}</p>}
      </Row>
    </>
  );
}

function AdvancedGroup({ d, set, onReset }: P & { onReset: () => void }) {
  const [ask, setAsk] = useState(false);
  return (
    <>
      <Row label="FPS overlay" hint="Frame rate and worst frame. Also Ctrl+Shift+F.">
        <Switch label="FPS overlay" on={d.fpsOverlay} onChange={(v) => set("fpsOverlay", v)} />
      </Row>
      <Row label="Reset all settings" hint="Back to defaults. Saved clusters are kept.">
        {ask ? (
          <span className="s-confirm inline-flex gap-[8px]">
            <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:1px_solid_var(--bad)] bg-panel text-bad" onClick={onReset}>
              Confirm reset
            </button>
            <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" onClick={() => setAsk(false)}>
              Keep
            </button>
          </span>
        ) : (
          <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:1px_solid_var(--bad)] bg-panel text-bad" onClick={() => setAsk(true)}>
            Reset all settings
          </button>
        )}
      </Row>
    </>
  );
}

function About({ d }: { d: Settings }) {
  const [version, setVersion] = useState("…");
  const [dir, setDir] = useState("");
  const [copied, setCopied] = useState(false);
  const [panel, setPanel] = useState<"policy" | "licenses" | null>(null);
  useEffect(() => {
    import("@tauri-apps/api/app").then((m) => m.getVersion()).then(setVersion, () => setVersion("dev"));
    import("@tauri-apps/api/path").then((m) => m.appDataDir()).then((p) => setDir(String(p ?? "")), () => { });
  }, []);
  const copy = () => {
    const { customThemes, ...rest } = d;
    const text = `Kafka Visualizer ${version}\n${navigator.userAgent}\nsettings: ${JSON.stringify({ ...rest, customThemes: customThemes.length })}`;
    navigator.clipboard.writeText(text).then(() => setCopied(true), () => { });
  };
  return (
    <>
      <Row label="Version">
        <span className="s-mono font-mono text-sm leading-[normal] font-normal text-muted [overflow-wrap:anywhere]">{version}</span>
      </Row>
      {dir && (
        <Row label="Data folder" hint="Saved clusters live here.">
          <span className="s-mono font-mono text-sm leading-[normal] font-normal text-muted [overflow-wrap:anywhere]">{dir}</span>
        </Row>
      )}
      <Row label="Diagnostics" hint="Version, OS and settings. No passwords.">
        <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] disabled:opacity-[0.5] disabled:cursor-default focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2 [border:var(--pill-border)] bg-panel text-text" onClick={copy}>
          Copy diagnostics
        </button>
        {copied && <p className="s-hint text-muted text-sm" role="status">Copied.</p>}
      </Row>
      <Row label="Privacy policy" hint="How your data is handled.">
        <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] [border:var(--pill-border)] bg-panel text-text border-0" onClick={() => setPanel("policy")}>View privacy policy</button>
      </Row>
      <Row label="Open source licenses" hint="Notices for dependencies.">
        <button className="btn px-[14px] py-[6px] rounded-pill font-ui font-medium text-base leading-[normal] cursor-pointer hover:enabled:[border-color:var(--card-hover)] [border:var(--pill-border)] bg-panel text-text border-0" onClick={() => setPanel("licenses")}>View open source licenses</button>
      </Row>
      {panel === "policy" && (
        <Panel title="Privacy policy" onClose={() => setPanel(null)}>
          {POLICY.map((t) => <p key={t} className="mb-[10px]">{t}</p>)}
        </Panel>
      )}
      {panel === "licenses" && (
        <Panel title="Open source licenses" onClose={() => setPanel(null)}>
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
