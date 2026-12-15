import { useEffect, useState } from "react";
import * as api from "../lib/api";
import type { ConfigOrigin, Snapshot, TopicConfig } from "../lib/api";
import { t, useLocale } from "../lib/i18n";
import type { LocaleKey } from "../locales/index";
import { humanConfig } from "../utils/config";
import { fmt } from "../utils/flow";
import { HOT_LAG } from "../utils/lag";
import { Card } from "../components/Card";
import { EmptyState } from "../components/EmptyState";
import { ErrorText } from "../components/ErrorText";
import { Skeleton } from "../components/Skeleton";
import { Table, Td, Th } from "../components/Table";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/Tooltip";

const SOURCE: Record<ConfigOrigin, LocaleKey> = { topic: "topic.srcTopic", broker: "topic.srcBroker", static: "topic.srcStatic", default: "topic.srcDefault", unknown: "topic.srcUnknown" };

const KEY_CONFIGS = ["retention.ms", "cleanup.policy", "min.insync.replicas", "max.message.bytes"];

function Value({ c }: { c: TopicConfig }) {
  const raw = c.sensitive ? null : c.value ?? "";
  const human = raw === null ? null : humanConfig(c.name, raw);
  if (raw === null) return <span>••••</span>;
  return human ? <Tooltip><TooltipTrigger><span>{human}</span></TooltipTrigger><TooltipContent>{raw}</TooltipContent></Tooltip> : <span>{raw}</span>;
}

interface Props {
  topic: string;
  snap: Snapshot | null;
  onPartition: (partition: number) => void;
  onGroup: (id: string) => void;
}

export default function Topic({ topic, snap, onPartition, onGroup }: Props) {
  useLocale();
  const [configs, setConfigs] = useState<TopicConfig[] | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    let live = true;
    api.topicConfigs(topic).then((c) => live && setConfigs(c), (e) => live && setError(String(e)));
    return () => { live = false; };
  }, [topic]);
  const partitions = snap?.topics.find((tp) => tp.name === topic)?.partitions ?? [];
  // Groups with lag on this topic, biggest first (same order as the chat tool topic_consumers).
  const groups = (snap?.groups ?? []).filter((g) => topic in g.lag).sort((a, b) => b.lag[topic] - a.lag[topic] || a.id.localeCompare(b.id));
  const all = configs ?? [];
  const changed = all.filter((c) => c.source === "topic");
  const others = all.filter((c) => c.source !== "topic").sort((a, b) => a.name.localeCompare(b.name));
  const shown = others;
  const keyConfigs = KEY_CONFIGS.map((n) => all.find((c) => c.name === n)).filter((c): c is TopicConfig => !!c);
  return (
    <>
      <div className="pt-[12px] px-[28px]">
        <h1 className="!font-ui !font-semibold !leading-[1.2] !text-5xl ![letter-spacing:var(--h3-track)]">{topic}</h1>
      </div>
      <div className="p-[28px] flex flex-col gap-[28px]">
        <section className="flex flex-col gap-[12px]">
          <h2 className="text-base font-semibold">{t("topic.configs")}</h2>
          {error ? <ErrorText>{error}</ErrorText> : !configs ? <Skeleton height={160} /> : (
            <>
              <div className="grid grid-cols-4 gap-[10px]">
                {keyConfigs.map((c) => (
                  <Card key={c.name} className={`relative ${c.source === "topic" ? "![border-color:var(--accent)]" : ""}`}>
                    <div className="font-mono text-sm text-muted">{c.name}{c.source === "topic" && <span className="text-accent"> *</span>}</div>
                    <div className="text-2xl font-semibold mt-[6px]"><Value c={c} /></div>
                    <div className="text-sm text-muted">{c.source === "topic" ? t("topic.setOnTopic") : t("topic.default")}</div>
                    {c.source === "topic" && <span className="absolute top-[12px] right-[12px] h-[7px] w-[7px] rounded-full bg-accent" />}
                  </Card>
                ))}
              </div>
              {keyConfigs.some((c) => c.source === "topic") && <p className="text-sm text-muted">{t("topic.overriddenNote")}</p>}
              <h3 className="text-sm uppercase tracking-wider text-muted mt-[6px]">{t("topic.changed", { n: changed.length })}</h3>
              {changed.length === 0 ? <EmptyState>{t("topic.noneChanged")}</EmptyState> : (
                <Card className="!p-0">
                  {changed.map((c) => (
                    <div key={c.name} className="flex items-center gap-[14px] px-[14px] py-[9px] border-t first:border-t-0 border-track">
                      <span className="font-mono flex-1">{c.name}</span>
                      <Value c={c} />
                      <span className="rounded-[6px] px-[6px] py-[1px] text-sm bg-accent/15 text-accent">{t(SOURCE[c.source])}</span>
                    </div>
                  ))}
                </Card>
              )}
              <div>
                <button className="inline-flex items-center gap-[8px] text-muted cursor-pointer py-[6px] [background:none] border-0 [font:inherit] hover:text-text" aria-expanded={open} onClick={() => { setOpen(!open); setMounted(true); }}>
                  <span aria-hidden="true" className={`inline-block [transition:transform_0.2s] ${open ? "rotate-90" : ""}`}>▸</span>
                  {t("topic.otherConfigs", { n: others.length })}
                </button>
                {mounted && (
                  <div inert={!open} className={open ? "extra grid grid-rows-[1fr] animate-[extra-open_220ms_ease-out]" : "extra closing grid grid-rows-[0fr] animate-[extra-close_220ms_ease-in]"}>
                    <div className="min-h-0 overflow-hidden">
                      <div className="flex flex-col gap-[10px] pt-[6px]">
                        {shown.length === 0 ? <EmptyState>{t("topic.noConfigs")}</EmptyState> : (
                          <Card className="!p-0 overflow-hidden">
                            <div className="grid grid-cols-2 gap-px bg-track">
                              {shown.map((c) => (
                                <div key={c.name} className="flex items-center gap-[14px] px-[14px] py-[9px] bg-panel">
                                  <span className="font-mono flex-1 truncate" title={c.name}>{c.name}</span>
                                  <Value c={c} />
                                </div>
                              ))}
                              {shown.length % 2 === 1 && <div className="bg-panel" />}
                            </div>
                          </Card>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </section>
        <section className="flex flex-col gap-[12px]">
          <h2 className="text-base font-semibold">{t("topic.partitions")}</h2>
          <Table head={<><Th>{t("topic.partition")}</Th><Th>{t("msg.offsets")}</Th><Th>{t("msg.leader")}</Th><Th>{t("cluster.replicas")}</Th><Th>{t("cluster.isr")}</Th></>}>
            {partitions.map((p) => (
              <tr key={p.id} className="cursor-pointer hover:bg-track" onClick={() => onPartition(p.id)}>
                <Td>{t("msg.partShort", { n: p.id })}</Td>
                <Td>{t("msg.offsetsRange", { from: fmt(p.low), to: fmt(p.high) })}</Td>
                <Td>{p.leader}</Td>
                <Td>{p.replicas.join(", ")}</Td>
                <Td className={p.underReplicated ? "text-bad" : ""}>{p.isr.join(", ")}</Td>
              </tr>
            ))}
          </Table>
        </section>
        <section className="flex flex-col gap-[12px]">
          <h2 className="text-base font-semibold">{t("msg.consumerGroups")}</h2>
          {!snap ? <Skeleton height={80} /> : groups.length === 0 ? <EmptyState>{t("topic.noGroups")}</EmptyState> : (
            <Table head={<><Th>{t("topic.group")}</Th><Th>{t("topic.state")}</Th><Th>{t("lag.members")}</Th><Th>{t("lag.lag")}</Th></>}>
              {groups.map((g) => (
                <tr key={g.id} className="cursor-pointer hover:bg-track" onClick={() => onGroup(g.id)}>
                  <Td><button type="button" className="bg-transparent border-0 p-0 font-[inherit] text-[inherit] text-left cursor-pointer focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2">{g.id}</button></Td>
                  <Td>{g.state}</Td>
                  <Td>{g.members}</Td>
                  <Td className={g.lag[topic] > HOT_LAG ? "text-bad" : ""}>{fmt(g.lag[topic])}</Td>
                </tr>
              ))}
            </Table>
          )}
        </section>
      </div>
    </>
  );
}
