// The review of a change file (docs/34, "The review"): changes made on the command line to records in the log,
// each with what it would do, before and after. The user takes or leaves each one; a change to a record edited since
// is left unless the user takes it. Import applies the changes taken as one import, which can be undone.

import { useMemo, useState } from "react";
import { afterPaint } from "../lib/motion.ts";
import type { ChangeStatus, InboxChange } from "@touchdown/core";
import { inSentence, sentenceGap, t } from "@touchdown/i18n";
import { planChanges, takeByDefault, type PlannedChange, type PlannedLine } from "@touchdown/core/view";
import { useApp } from "../data/context.tsx";
import { beforeImport, useImportUnderway } from "../data/inbox.ts";
import { codeStyle } from "../lib/codes.ts";
import { Icon } from "../lib/icons.tsx";
import { FindingList } from "./Findings.tsx";

/** Edits show every field as before → after; the others name what they do. */
const AS_EDIT = new Set<InboxChange["op"]>(["edit", "airframe", "family", "settings"]);

function Line({ p, l }: { p: PlannedChange; l: PlannedLine }) {
  if (AS_EDIT.has(p.change.op) || (l.before && l.after)) {
    return (
      <li className="suggestion__change">
        <span className="suggestion__field">{l.label}</span> <span className="suggestion__old">{l.before || t("import.empty")}</span> <Icon name="arrow-right" className="icon suggestion__arrow" /> <b>{l.after || t("import.empty")}</b>
      </li>
    );
  }
  return (
    <li className="suggestion__change">
      <span className="suggestion__field">{l.label}</span> {l.after ? <b>{l.after}</b> : <span className="suggestion__old">{l.before}</span>}
    </li>
  );
}

export interface ChangeReviewProps {
  fileName: string;
  /** What the file is, for the heading: "Changes from the command line, 24 Oct 2026 at 15:30". */
  label: string;
  /** The command that made it: "./touchdown edit". */
  madeBy: string | null;
  changes: InboxChange[];
  /** From the inbox: it can be discarded there. */
  fromInbox: boolean;
  onBack: () => void;
  onImported: (applied: number, batchId: string, messages: string[]) => void;
  onDiscard: () => void;
  /** The file left the inbox while it was open, imported or discarded elsewhere. */
  onGone: () => void;
}

export function ChangeReview({ fileName, label, madeBy, changes, fromInbox, onBack, onImported, onDiscard, onGone }: ChangeReviewProps) {
  const { app, version } = useApp();
  // What the user chose, by change; the rest follow takeByDefault.
  const [chosen, setChosen] = useState<Map<number, boolean>>(new Map());
  const take = (i: number, status: ChangeStatus) => chosen.get(i) ?? takeByDefault(i, status);
  const settings = app.settings();
  const planNow = () => planChanges(app.store, app.ref, changes, { codes: codeStyle(), unit: settings.distanceUnit, models: settings.modelNaming, showPrivate: true, take });
  const plan = useMemo(
    planNow,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [app, version, changes, chosen],
  );
  const usable = (p: PlannedChange) => p.status === "pending" || p.status === "changed";
  const taken = plan.changes.filter((p) => usable(p) && take(p.index, p.status));
  const changedSince = plan.changes.filter((p) => p.status === "changed").length;
  const nothing = plan.changes.length - plan.open;

  const [busy, setBusy] = useState(false);
  useImportUnderway(busy);
  const [notice, setNotice] = useState<string | null>(null);
  const commit = async () => {
    if (busy) return;
    // The button shows it is working before the import holds the page.
    setBusy(true);
    await afterPaint();
    // The same file may have been imported elsewhere while the review was open (docs/21, "One file in two places"):
    // the log is synced and the file looked for again first, and a change whose state moved meanwhile is shown again.
    if (fromInbox && (await beforeImport(app, fileName)) === "gone") return onGone();
    if (planNow().changes.some((p, i) => p.status !== plan.changes[i]?.status)) {
      setNotice(t("import.inbox.logChanged"));
      setBusy(false);
      return;
    }
    const r = app.applyChanges(changes, take, fileName);
    onImported(r.applied, r.batchId, r.messages);
  };

  return (
    <div className="page page--wide">
      <nav className="crumbs" aria-label={t("common.back")}>
        <button type="button" className="link-btn" onClick={onBack}>
          <Icon name="arrow-left" /> {t("import.chooseAnother")}
        </button>
      </nav>
      <h1 className="form-title">{t("import.review.title", { name: inSentence(label) })}</h1>
      <p className="lead lead--flight">
        {t("import.changes.lead", { count: plan.changes.length, made: madeBy ? "yes" : "no", command: madeBy ?? "", partial: plan.open < plan.changes.length ? "yes" : "no", open: plan.open, nothing })}
        {changedSince > 0 && `${sentenceGap()}${t("import.changes.changedSince", { count: changedSince })}`}
      </p>
      <ul className="changes">
        {plan.changes.map((p) => {
          const on = usable(p) && take(p.index, p.status);
          return (
            <li key={p.index} className={`change${on ? "" : " is-off"}`}>
              <label className="change__head">
                <input type="checkbox" checked={on} disabled={!usable(p)} onChange={(e) => setChosen((prev) => new Map(prev).set(p.index, e.target.checked))} />
                <span className="change__action">{p.action}</span>
                <span className="change__title">{p.title}</span>
              </label>
              {p.note && (
                <p className="change__note">
                  <Icon name={p.status === "changed" ? "triangle-alert" : "info"} />
                  <span>
                    {p.note}
                    {p.status === "changed" && `${sentenceGap()}${t("import.changes.tickAnyway")}`}
                  </span>
                </p>
              )}
              {p.lines.length > 0 && (
                <ul className="change__lines">
                  {p.lines.map((l) => (
                    <Line key={l.field} p={p} l={l} />
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {plan.findings.length > 0 && (
        <section className="section">
          <div className="section__head">
            <h2 className="section__title">{t("import.changes.checks")}</h2>
            <span className="section__aside">{t("import.changes.findings", { count: plan.findings.length })}</span>
          </div>
          <FindingList findings={plan.findings} showRule readOnly />
        </section>
      )}
      {notice && (
        <p className="status-line status-line--check" role="alert">
          <Icon name="triangle-alert" />
          <span>{notice}</span>
        </p>
      )}
      <div className="commit-bar" aria-busy={busy}>
        <p role="status">{busy ? t("import.importing") : t("import.changes.commit", { count: taken.length, left: taken.length < plan.open ? plan.open - taken.length : 0 })}</p>
        <div className="commit-bar__actions">
          {fromInbox && (
            <button type="button" className="btn btn--ghost" onClick={onDiscard} disabled={busy}>
              {t("import.discardFile")}
            </button>
          )}
          <button type="button" className="btn btn--primary" onClick={() => void commit()} disabled={!taken.length || busy}>
            <Icon name={busy ? "loader-circle" : "check"} />
            {t("import.changes.import", { count: taken.length })}
          </button>
        </div>
      </div>
    </div>
  );
}
