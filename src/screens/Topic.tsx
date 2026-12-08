import { useEffect, useState } from "react";
import * as api from "../lib/api";
import type { ConfigOrigin, Snapshot, TopicConfig } from "../lib/api";
import { t, useLocale } from "../lib/i18n";
import type { LocaleKey } from "../locales/index";
import { humanConfig } from "../utils/config";
import { fmt } from "../utils/flow";
import { EmptyState } from "../components/EmptyState";
import { ErrorText } from "../components/ErrorText";
import { Search } from "../components/Search";
import { Skeleton } from "../components/Skeleton";
import { Switch } from "../components/Switch";
import { Table, Td, Th } from "../components/Table";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/Tooltip";

const SOURCE: Record<ConfigOrigin, LocaleKey> = { topic: "topic.srcTopic", broker: "topic.srcBroker", static: "topic.srcStatic", default: "topic.srcDefault", unknown: "topic.srcUnknown" };

interface Props {
  topic: string;
  snap: Snapshot | null;
  onPartition: (partition: number) => void;
}

export default function Topic({ topic, snap, onPartition }: Props) {
  useLocale();
  const [configs, setConfigs] = useState<TopicConfig[] | null>(null);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [onlyOverridden, setOnlyOverridden] = useState(false);
  useEffect(() => {
    let live = true;
    api.topicConfigs(topic).then((c) => live && setConfigs(c), (e) => live && setError(String(e)));
    return () => { live = false; };
  }, [topic]);
  const partitions = snap?.topics.find((tp) => tp.name === topic)?.partitions ?? [];
  const needle = q.trim().toLowerCase();
  const shown = (configs ?? []).filter((c) => (!onlyOverridden || c.source === "topic") && c.name.toLowerCase().includes(needle));
  return (
    <>
      <div className="pt-[12px] px-[28px]">
        <h1 className="!font-ui !font-semibold !leading-[1.2] !text-5xl ![letter-spacing:var(--h3-track)]">{topic}</h1>
      </div>
      <div className="p-[28px] flex flex-col gap-[28px]">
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
          <div className="flex items-center gap-[16px]">
            <h2 className="text-base font-semibold">{t("topic.configs")}</h2>
            <div className="w-[220px] ml-auto"><Search onChange={setQ} placeholder={t("topic.searchConfigs")} /></div>
            <label className="inline-flex items-center gap-[8px] text-muted cursor-pointer">
              <Switch label={t("topic.onlyOverridden")} on={onlyOverridden} onChange={setOnlyOverridden} />
              {t("topic.onlyOverridden")}
            </label>
          </div>
          {error ? <ErrorText>{error}</ErrorText> : !configs ? <Skeleton height={160} /> : shown.length === 0 ? <EmptyState>{t("topic.noConfigs")}</EmptyState> : (
            <Table head={<><Th>{t("topic.name")}</Th><Th>{t("topic.value")}</Th><Th>{t("topic.status")}</Th><Th>{t("topic.source")}</Th></>}>
              {shown.map((c) => {
                const raw = c.sensitive ? null : c.value ?? "";
                const human = raw === null ? null : humanConfig(c.name, raw);
                const overridden = c.source === "topic";
                return (
                  <tr key={c.name}>
                    <Td>{c.name}</Td>
                    <Td>
                      {raw === null ? "••••" : human ? <Tooltip><TooltipTrigger><span>{human}</span></TooltipTrigger><TooltipContent>{raw}</TooltipContent></Tooltip> : raw}
                    </Td>
                    <Td>
                      <span className={`inline-grid place-items-center rounded-[6px] px-[6px] py-[1px] text-sm ${overridden ? "bg-accent/15 text-accent" : "bg-chip text-muted"}`}>
                        {overridden ? t("topic.overridden") : t("topic.default")}
                      </span>
                    </Td>
                    <Td className="text-muted">{t(SOURCE[c.source])}</Td>
                  </tr>
                );
              })}
            </Table>
          )}
        </section>
      </div>
    </>
  );
}
