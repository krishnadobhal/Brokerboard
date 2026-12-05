const KNOB = "after:content-[''] after:absolute after:top-[3px] after:left-[3px] after:h-[16px] after:w-[16px] after:rounded-[50%] after:bg-panel after:[box-shadow:var(--knob-shadow)] after:[transition:left_0.15s]";

export function Switch({ label, on, onChange }: { label: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={`s-sw border-0 relative w-[38px] h-[22px] rounded-[99px] cursor-pointer p-0 ${KNOB} ${on ? "on bg-accent [border-color:var(--accent)] after:left-[19px]" : "bg-track"}`}
      onClick={() => onChange(!on)}
    />
  );
}
