import { useEffect, useState } from "react";
import * as api from "../lib/api";
import type { Snapshot, Topic } from "../lib/api";
import { t } from "../lib/i18n";
import { toastError } from "../lib/toast";
import { Card } from "../components/Card";
import { Search } from "../components/Search";
import { Dropdown } from "../components/Dropdown";
import { GroupRow, Table, Td, Th } from "../components/Table";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/Tooltip";

const TONE = { accent: "bg-accent/15 text-accent", bad: "bg-bad/15 text-bad", "": "bg-chip text-text" };
const Chip = ({ tone, children, host }: { tone: keyof typeof TONE; children: number; host?: string }) => {
  const chip = <span className={`inline-grid min-w-[26px] place-items-center rounded-[6px] px-[6px] py-[1px] text-sm ${TONE[tone]}`}>{children}</span>;
  return host ? <Tooltip><TooltipTrigger>{chip}</TooltipTrigger><TooltipContent>{host}</TooltipContent></Tooltip> : chip;
};

export default function Cluster({ snap, onOpenPartition, onOpenTopic }: { snap: Snapshot; onOpenPartition: (topic: string, id: number) => void; onOpenTopic: (topic: string) => void }) {
  const [only, setOnly] = useState(false);
  const [q, setQ] = useState("");
  const [broker, setBroker] = useState("");
  const host = Object.fromEntries(snap.brokerList.map((b) => [b.id, `${b.host}:${b.port}`]));
  const total = snap.topics.reduce((n, tp) => n + tp.partitions.length, 0);
  const leads = (id: number) => snap.topics.reduce((n, tp) => n + tp.partitions.filter((p) => p.leader === id).length, 0);
  const count = (id: number, f: "replicas" | "isr") => snap.topics.reduce((n, tp) => n + tp.partitions.filter((p) => p[f].includes(id)).length, 0);
  const urp = snap.topics.reduce((n, tp) => n + tp.partitions.filter((p) => p.underReplicated).length, 0);
  const [topics, setTopics] = useState<Topic[]>([]);
  useEffect(() => {
    let live = true; // drop stale answers when filters change mid-flight
    api.clusterTopics({ query: q, broker: broker ? +broker : null, onlyUrp: only }).then((r) => live && setTopics(r), (e) => live && toastError({ title: t("toast.topicsFailed"), description: String(e) }));
    return () => { live = false; };
  }, [snap, q, broker, only]);
  return (
    <div className="cluster p-[28px] flex flex-col gap-[20px]">
      <div className="grid gap-[12px] [grid-template-columns:repeat(auto-fill,minmax(220px,1fr))]">
        {snap.brokerList.map((b) => {
          const n = leads(b.id), reps = count(b.id, "replicas"), sync = count(b.id, "isr");
          return (
            <Card key={b.id} className="flex flex-col gap-[6px]">
              <span className="text-muted text-sm">{t("msg.brokerRef", { id: b.id })}</span>
              <span className="font-mono text-base font-semibold">{b.host}:{b.port}</span>
              <div className="h-[4px] rounded-full bg-chip overflow-hidden"><div className="h-full bg-accent" style={{ width: `${total ? (n / total) * 100 : 0}%` }} /></div>
              <span className="text-muted text-sm">{t("cluster.leads", { n })}</span>
              <span className="text-muted text-sm">{t("cluster.replicas")} <b className="text-text font-mono">{reps}</b> · {t("cluster.isr")} <b className={`font-mono ${sync < reps ? "text-bad" : "text-text"}`}>{sync}</b></span>
            </Card>
          );
        })}
      </div>
      <div className="flex items-center gap-[16px] text-base">
        <span className={`rounded-full px-[10px] py-[3px] font-semibold ${urp ? "bg-bad/15 text-bad" : "bg-ok/15 text-ok"}`}>{urp ? t("cluster.urpCount", { n: urp }) : t("cluster.allHealthy")}</span>
        <div className="w-[220px] ml-auto"><Search onChange={setQ} placeholder={t("cluster.topic")} debounce duration={250} /></div>
        <Dropdown
          label={t("cluster.brokerOne")} value={broker} onChange={setBroker}
          options={[{ value: "", label: t("cluster.allBrokers") }, ...snap.brokerList.map((b) => ({ value: String(b.id), label: t("msg.brokerRef", { id: b.id }) }))]}
        />
        <label className="inline-flex items-center gap-[6px] text-muted cursor-pointer">
          <input type="checkbox" className="cb" aria-label={t("cluster.onlyUrp")} checked={only} onChange={(e) => setOnly(e.target.checked)} />
          {t("cluster.onlyUrp")}
        </label>
      </div>
      <Table head={<>
        <Th className="w-[28px]" />
        <Th>{t("cluster.topic")}</Th>
        <Th>{t("msg.leader")}</Th>
        <Th>{t("cluster.replicas")}</Th>
        <Th>{t("cluster.isr")}</Th>
        <Th className="w-[180px]" />
      </>}>
        {topics.flatMap((tp) => [
          <GroupRow key={tp.name} cols={6}><button className="p-0 border-0 [background:none] [font:inherit] text-text cursor-pointer hover:underline focus-visible:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent focus-visible:outline-offset-2" onClick={() => onOpenTopic(tp.name)}>{tp.name}</button><span className="ml-[8px] text-muted text-sm font-normal">{tp.partitions.length}</span></GroupRow>,
          ...tp.partitions.map((p) => (
            <tr key={`${tp.name}:${p.id}`}>
              <td className="pl-[16px]"><span aria-hidden className={`block size-[8px] rounded-full ${p.underReplicated ? "bg-bad" : "bg-ok"}`} /></td>
              <Td className="text-muted">{t("flow.partitionShort", { id: p.id })}</Td>
              <Td><Chip tone="accent" host={host[p.leader]}>{p.leader}</Chip></Td>
              <Td><div className="flex flex-wrap gap-[4px]">{p.replicas.map((r) => <Chip key={r} tone={p.isr.includes(r) ? "" : "bad"} host={host[r]}>{r}</Chip>)}</div></Td>
              <Td><div className="flex flex-wrap gap-[4px]">{p.isr.map((r) => <Chip key={r} tone="" host={host[r]}>{r}</Chip>)}</div></Td>
              <Td className="text-right">
                {p.underReplicated && (
                  <button className="whitespace-nowrap rounded-full bg-bad/15 text-bad border-0 cursor-pointer px-[10px] py-[2px] text-sm font-sans hover:bg-bad/25" onClick={() => onOpenPartition(tp.name, p.id)}>{t("cluster.urp")}</button>
                )}
              </Td>
            </tr>
          )),
        ])}
      </Table>
    </div>
  );
}
